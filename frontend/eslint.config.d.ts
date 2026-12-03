import type { Linter } from 'eslint';

export function createEslintConfig(rootDir?: string): Linter.Config[];

declare const config: Linter.Config[];
export default config;
