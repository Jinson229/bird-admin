import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { createEslintConfig } from '../eslint.config.js';

const fixtureRoot = path.resolve(import.meta.dirname, 'fixtures/eslint-boundary');

function createFixtureLinter(): ESLint {
  return new ESLint({
    cwd: fixtureRoot,
    overrideConfigFile: true,
    overrideConfig: createEslintConfig(fixtureRoot),
  });
}

describe('ESLint 6-layer module boundaries and no-cycle rules', () => {
  it('allows src/modules/index.ts assembly entry, ui importing ui-hook, and module-to-module public exports', async () => {
    const eslint = createFixtureLinter();
    const results = await eslint.lintFiles([
      'src/modules/index.ts',
      'src/modules/alpha/index.ts',
      'src/modules/beta/index.ts',
    ]);

    const errors = results.flatMap((r) => r.messages.filter((m) => m.severity === 2));
    expect(errors).toEqual([]);

    const uiToMobileHook = await eslint.lintText(
      "import { useIsMobile } from '@/common/hooks/use-mobile';\nexport const ok = useIsMobile;\n",
      { filePath: path.join(fixtureRoot, 'src/components/ui/sidebar.tsx') }
    );
    expect(uiToMobileHook[0]?.messages.filter((m) => m.severity === 2)).toEqual([]);
  });

  it('rejects deep internal imports from module-registry (src/modules/index.ts) and cross-module internals', async () => {
    const eslint = createFixtureLinter();

    const registryDeep = await eslint.lintText(
      "import { alphaInternal } from '@/modules/alpha/internal';\nexport const bad = alphaInternal;\n",
      { filePath: path.join(fixtureRoot, 'src/modules/index.ts') }
    );
    expect(registryDeep[0]?.messages.map((m) => m.ruleId)).toContain('boundaries/dependencies');

    const crossModuleDeep = await eslint.lintText(
      "import { alphaInternal } from '@/modules/alpha/internal';\nexport const leak = alphaInternal;\n",
      { filePath: path.join(fixtureRoot, 'src/modules/beta/internal.ts') }
    );
    expect(crossModuleDeep[0]?.messages.map((m) => m.ruleId)).toContain('boundaries/dependencies');
  });

  it('rejects common importing modules, ui coupling to common/http, explicit any, and import cycles', async () => {
    const eslint = createFixtureLinter();

    const commonToModule = await eslint.lintText(
      "import { registeredModules } from '@/modules';\nexport const bad = registeredModules;\n",
      { filePath: path.join(fixtureRoot, 'src/common/bad.ts') }
    );
    expect(commonToModule[0]?.messages.map((m) => m.ruleId)).toContain('boundaries/dependencies');

    const uiToHttp = await eslint.lintText(
      "import { apiMarker } from '@/common/http/client';\nexport const bad = apiMarker;\n",
      { filePath: path.join(fixtureRoot, 'src/components/ui/bad-button.tsx') }
    );
    expect(uiToHttp[0]?.messages.map((m) => m.ruleId)).toContain('boundaries/dependencies');

    const explicitAny = await eslint.lintText(
      'export function bad(x: any): unknown { return x; }\n',
      { filePath: path.join(fixtureRoot, 'src/common/any.ts') }
    );
    expect(explicitAny[0]?.messages.map((m) => m.ruleId)).toContain('@typescript-eslint/no-explicit-any');

    const cycleResults = await eslint.lintFiles(['src/common/cycleA.ts']);
    expect(cycleResults[0]?.messages.map((m) => m.ruleId)).toContain('import-x/no-cycle');
  });
});
