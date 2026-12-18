import type { ParsedSseFrame } from './types';

/**
 * 增量 SSE（text/event-stream）文本帧解析器：
 * - 兼容 \n、\r\n 与孤立 \r 换行符，支持跨 chunk 任意位置拆包；
 * - 支持多行 data: 拼接、event: / id: / retry: 字段解析；
 * - 自动忽略注释心跳行（以 ":" 开头，如 ": ping"）与空块。
 */
export class SseStreamParser {
  private buffer = '';
  private eventName = 'message';
  private dataLines: string[] = [];
  private lastEventId: string | null = null;
  private retryMs: number | null = null;

  /**
   * 喂入新到达的解码文本片段，返回本次完整闭合的 SSE 帧列表。
   */
  feed(chunk: string): ParsedSseFrame[] {
    if (chunk === '') {
      return [];
    }

    // 统一将 \r\n 规整为 \n；若 chunk 末尾恰好落在 \r 上，保留至下一次 feed 判断是否与 \n 配对
    const combined = this.buffer + chunk;
    const endsWithCarriageReturn = combined.endsWith('\r');
    const processable = endsWithCarriageReturn ? combined.slice(0, -1) : combined;
    const normalized = processable.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    const lines = normalized.split('\n');
    const tail = lines.pop() ?? '';
    this.buffer = endsWithCarriageReturn ? `${tail}\r` : tail;

    const frames: ParsedSseFrame[] = [];
    for (const line of lines) {
      const frame = this.processLine(line);
      if (frame !== null) {
        frames.push(frame);
      }
    }

    return frames;
  }

  /**
   * 流自然结束时刷出末尾未以空行结尾的残留帧（如有）。
   */
  flush(): ParsedSseFrame[] {
    const frames: ParsedSseFrame[] = [];
    if (this.buffer !== '') {
      const normalized = this.buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      this.buffer = '';
      for (const line of normalized.split('\n')) {
        const frame = this.processLine(line);
        if (frame !== null) {
          frames.push(frame);
        }
      }
    }

    const finalFrame = this.dispatchCurrentFrame();
    if (finalFrame !== null) {
      frames.push(finalFrame);
    }

    return frames;
  }

  reset(): void {
    this.buffer = '';
    this.eventName = 'message';
    this.dataLines = [];
    this.lastEventId = null;
    this.retryMs = null;
  }

  private processLine(line: string): ParsedSseFrame | null {
    if (line === '') {
      return this.dispatchCurrentFrame();
    }

    // 注释行（例如服务端 25s 心跳 ": ping"）直接忽略
    if (line.startsWith(':')) {
      return null;
    }

    const colonIndex = line.indexOf(':');
    let field: string;
    let value: string;
    if (colonIndex === -1) {
      field = line;
      value = '';
    } else {
      field = line.slice(0, colonIndex);
      value = line.slice(colonIndex + 1);
      if (value.startsWith(' ')) {
        value = value.slice(1);
      }
    }

    switch (field) {
      case 'event':
        this.eventName = value !== '' ? value : 'message';
        break;
      case 'data':
        this.dataLines.push(value);
        break;
      case 'id':
        if (!value.includes('\0')) {
          this.lastEventId = value;
        }
        break;
      case 'retry': {
        if (/^\d+$/.test(value)) {
          this.retryMs = Number.parseInt(value, 10);
        }
        break;
      }
      default:
        break;
    }

    return null;
  }

  private dispatchCurrentFrame(): ParsedSseFrame | null {
    if (this.dataLines.length === 0) {
      this.eventName = 'message';
      this.retryMs = null;
      return null;
    }

    const frame: ParsedSseFrame = {
      event: this.eventName,
      data: this.dataLines.join('\n'),
      id: this.lastEventId,
      retry: this.retryMs,
    };

    this.eventName = 'message';
    this.dataLines = [];
    this.retryMs = null;

    return frame;
  }
}
