import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import { AiPromptBuilder } from '../src/engine/aiPromptBuilder';
import { ProofCodeEngine } from '../src/engine/proofCodeEngine';
import { RiskEngine } from '../src/rules/riskEngine';
import { ProofCodeSidebarProvider } from '../src/ui/sidebarViewProvider';
import { ProofCodeWebviewPanel } from '../src/ui/webviewPanel';
import { VerificationReport } from '../src/types';

describe('Vibe Coder Workflow & UI Studio', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proofcode-vibe-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('should detect broken local relative imports (PC-IMPORT-002) and allow valid ones', () => {
    const validTarget = path.join(tempDir, 'utils.ts');
    fs.writeFileSync(validTarget, 'export const ok = true;', 'utf8');

    const mainFile = path.join(tempDir, 'index.ts');
    const code = `
import { ok } from './utils';
import { missing } from './hallucinated/nonexistentHelper';
export { ok, missing };
`;
    fs.writeFileSync(mainFile, code, 'utf8');

    const risks = RiskEngine.analyzeFile(mainFile, code);
    const localImportRisks = risks.filter((r) => r.ruleId === 'PC-IMPORT-002');
    expect(localImportRisks).toHaveLength(1);
    expect(localImportRisks[0].severity).toBe('HIGH');
    expect(localImportRisks[0].title).toContain('./hallucinated/nonexistentHelper');
  });

  it('should detect AI truncation markers (// ... existing code ...) as PC-STUB-001', () => {
    const file = path.join(tempDir, 'service.ts');
    const code = `
export function processCheckout(userId: string) {
  // ... existing code ...
  return true;
}
`;
    fs.writeFileSync(file, code, 'utf8');

    const risks = RiskEngine.analyzeFile(file, code);
    const stub = risks.find((r) => r.ruleId === 'PC-STUB-001');
    expect(stub).toBeDefined();
    expect(stub?.severity).toBe('HIGH');
    expect(stub?.title).toContain('AI Truncated Code');
  });

  it('should never fake TypeScript or ESLint PASS when live checks did not run', async () => {
    const engine = new ProofCodeEngine(process.cwd());
    const report = await engine.verify({
      targetFiles: [path.join(process.cwd(), 'src/index.ts')],
      runLiveTests: false
    });

    expect(report.checks.typescript.status).toBe('SKIPPED');
    expect(report.checks.eslint.status).toBe('SKIPPED');
    expect(report.checks.unitTests.status).toBe('SKIPPED');
  });

  it('should include live editorRisks and editorChecks when provided', async () => {
    const targetFile = path.join(process.cwd(), 'src/index.ts');
    const engine = new ProofCodeEngine(process.cwd());
    const report = await engine.verify({
      targetFiles: [targetFile],
      runLiveTests: false,
      editorChecks: {
        typescript: {
          name: 'TypeScript',
          status: 'FAIL',
          message: '1 TypeScript compiler error detected',
          details: 'src/index.ts:5 - Type mismatch'
        }
      },
      editorRisks: [
        {
          id: 'PC-TSC-TEST-1',
          ruleId: 'PC-TSC-001',
          category: 'quality',
          title: 'TypeScript Compilation Error',
          severity: 'HIGH',
          description: "Property 'foo' does not exist on type 'Bar'.",
          file: targetFile,
          line: 5,
          snippet: 'return bar.foo;',
          evidenceTrace: [],
          recommendation: 'Fix the property access'
        }
      ]
    });

    expect(report.checks.typescript.status).toBe('FAIL');
    expect(report.verdict).toBe('BLOCKED');
    expect(report.risks.some((r) => r.ruleId === 'PC-TSC-001')).toBe(true);
  });

  it('should generate copy-ready AI Fix Prompts with exact files, callers, and compiler failures', () => {
    const report: VerificationReport = {
      timestamp: new Date().toISOString(),
      repoRoot: '/repo',
      branch: 'main',
      score: { total: 65, deductions: [] },
      verdict: 'BLOCKED',
      summary: {
        filesChanged: 1,
        linesAdded: 12,
        linesDeleted: 2,
        symbolsAffected: 1,
        apiRoutesAffected: 0,
        testsAdded: 0,
        testsAffected: 0,
        highRiskCount: 1,
        mediumRiskCount: 0,
        lowRiskCount: 0
      },
      impact: {
        changedFiles: ['/repo/src/auth.ts'],
        changedSymbols: [
          {
            symbolName: 'verifyUser',
            kind: 'function',
            filePath: '/repo/src/auth.ts',
            callers: [
              {
                callerName: 'loginHandler',
                filePath: '/repo/src/routes/login.ts',
                line: 20,
                hasTest: false
              }
            ],
            isApiRoute: false
          }
        ],
        affectedFiles: [],
        affectedCallers: [
          {
            callerName: 'loginHandler',
            filePath: '/repo/src/routes/login.ts',
            line: 20,
            hasTest: false
          }
        ],
        affectedRoutes: [],
        totalCallersCount: 1,
        untestedCallersCount: 1
      },
      risks: [
        {
          id: 'r1',
          ruleId: 'PC-IMPORT-002',
          category: 'reliability',
          title: "Broken Local Import ('./missing')",
          severity: 'HIGH',
          description: "Relative module './missing' does not exist.",
          file: '/repo/src/auth.ts',
          line: 2,
          snippet: "import { x } from './missing';",
          evidenceTrace: [],
          recommendation: 'Fix import path'
        }
      ],
      rules: [],
      checks: {
        typescript: {
          name: 'TypeScript',
          status: 'FAIL',
          message: '1 error',
          details: 'src/auth.ts:2 Cannot find module ./missing'
        },
        eslint: { name: 'ESLint', status: 'SKIPPED' },
        unitTests: { name: 'Unit Tests', status: 'SKIPPED' },
        build: { name: 'Build', status: 'SKIPPED' }
      }
    };

    const fullPrompt = AiPromptBuilder.buildFullFixPrompt(report);
    expect(fullPrompt).toContain('Fix the verified issues below');
    expect(fullPrompt).toContain('src/auth.ts:2');
    expect(fullPrompt).toContain('loginHandler');
    expect(fullPrompt).toContain('TypeScript (FAIL)');

    const singlePrompt = AiPromptBuilder.buildSingleRiskPrompt(report.risks[0], '/repo');
    expect(singlePrompt).toContain('src/auth.ts');
    expect(singlePrompt).toContain('PC-IMPORT-002');

    const testPrompt = AiPromptBuilder.buildTestPrompt(report);
    expect(testPrompt).toContain('loginHandler');
    expect(testPrompt).toContain('src/routes/login.ts:20');
  });

  it('should render AI Vibe Check sidebar and redesigned Webview Studio HTML', () => {
    const report: VerificationReport = {
      timestamp: new Date().toISOString(),
      repoRoot: '/workspace',
      branch: 'feat/vibe',
      score: { total: 80, deductions: [] },
      verdict: 'NEEDS_REVIEW',
      summary: {
        filesChanged: 1,
        linesAdded: 10,
        linesDeleted: 2,
        symbolsAffected: 1,
        apiRoutesAffected: 0,
        testsAdded: 0,
        testsAffected: 0,
        highRiskCount: 0,
        mediumRiskCount: 1,
        lowRiskCount: 0
      },
      impact: {
        changedFiles: ['/workspace/src/app.ts'],
        changedSymbols: [],
        affectedFiles: [],
        affectedCallers: [],
        affectedRoutes: [],
        totalCallersCount: 0,
        untestedCallersCount: 0
      },
      risks: [
        {
          id: 'risk-env-1',
          ruleId: 'PC-ENV-001',
          category: 'security',
          title: 'Non-Null Asserted Environment Variable (process.env.SECRET!)',
          severity: 'HIGH',
          description: 'May throw at runtime',
          file: '/workspace/src/app.ts',
          line: 4,
          snippet: 'const s = process.env.SECRET!;',
          evidenceTrace: [],
          recommendation: 'Provide fallback'
        }
      ],
      rules: [],
      checks: {
        typescript: { name: 'TypeScript', status: 'PASS' },
        eslint: { name: 'ESLint', status: 'SKIPPED' },
        unitTests: { name: 'Unit Tests', status: 'SKIPPED' },
        build: { name: 'Build', status: 'SKIPPED' }
      }
    };

    const sidebar = new ProofCodeSidebarProvider(vscode.Uri.file('/ext'));
    const mockSidebarWebview: any = {
      html: '',
      options: {},
      onDidReceiveMessage: () => ({ dispose: () => {} })
    };
    sidebar.resolveWebviewView({ webview: mockSidebarWebview } as any, {} as any, {} as any);
    sidebar.setReport(report, 'diff');

    expect(mockSidebarWebview.html).toContain('Copy AI Fix Prompt');
    expect(mockSidebarWebview.html).toContain('Auto-Fix Safe Issues (1)');
    expect(mockSidebarWebview.html).toContain('Open Full Studio');
    expect(mockSidebarWebview.html).toContain('copy-one-ai');
    expect(mockSidebarWebview.html).toContain('fix-one-btn');

    const mockWebview: any = {
      html: '',
      onDidReceiveMessage: () => ({ dispose: () => {} }),
      asWebviewUri: (uri: any) => uri,
      cspSource: 'https:'
    };
    (vscode.window.createWebviewPanel as any) = () => ({
      webview: mockWebview,
      onDidDispose: () => ({ dispose: () => {} }),
      reveal: () => {},
      dispose: () => {}
    });

    ProofCodeWebviewPanel.currentPanel = undefined;
    ProofCodeWebviewPanel.createOrShow(
      vscode.Uri.file('/ext'),
      report,
      async () => {},
      async () => {}
    );

    expect(mockWebview.html).toContain('id="btn-copy-ai"');
    expect(mockWebview.html).toContain('✨ Fix with AI');
    expect(mockWebview.html).toContain('id="btn-verify-project"');
    expect(mockWebview.html).toContain('quick-fix-btn');
    expect(mockWebview.html).toContain('ignore-rule-btn');
  });

  it('should detect broken tsconfig @/ alias imports, empty JSX handlers, debugger, and localhost URLs', async () => {
    const { AutoFixEngine } = await import('../src/fixer/autoFixEngine');

    fs.writeFileSync(
      path.join(tempDir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
      'utf8'
    );
    fs.mkdirSync(path.join(tempDir, 'src', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'src', 'lib', 'ok.ts'), 'export const x = 1;', 'utf8');

    const compPath = path.join(tempDir, 'src', 'Page.tsx');
    const code = `
import { x } from '@/lib/ok';
import { nope } from '@/lib/missingAliasFile';

export function Page() {
  debugger;
  const load = () => fetch('http://localhost:3000/api/data');
  return <button onClick={() => {}}>Save {x}</button>;
}
`;
    fs.writeFileSync(compPath, code, 'utf8');

    const risks = RiskEngine.analyzeFile(compPath, code);
    expect(risks.filter((r) => r.ruleId === 'PC-IMPORT-002')).toHaveLength(1);
    expect(risks.some((r) => r.ruleId === 'PC-QUAL-001')).toBe(true);
    expect(risks.some((r) => r.ruleId === 'PC-STUB-002')).toBe(true);
    expect(risks.some((r) => r.ruleId === 'PC-ENV-002')).toBe(true);

    // AutoFix should delete debugger line
    const dbgRisk = risks.find((r) => r.ruleId === 'PC-QUAL-001')!;
    const fixRes = AutoFixEngine.fixContent(compPath, code, [dbgRisk]);
    expect(fixRes.appliedFixes).toHaveLength(1);
    expect(fixRes.newContent).not.toContain('debugger;');
  });
});
