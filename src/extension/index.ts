import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ProofCodeEngine as ProofCodeEngineType } from '../engine/proofCodeEngine';
import type { ProjectRulesEngine as ProjectRulesEngineType } from '../rules/projectRulesEngine';
import { ReportFormatter } from '../engine/reportFormatter';
import { AiPromptBuilder } from '../engine/aiPromptBuilder';
import { CheckResult, RiskFinding, VerificationReport } from '../types';
import { ProofCodeCodeActionProvider } from '../ui/codeActionProvider';
import { ProofCodeCodeLensProvider } from '../ui/codeLensProvider';
import { ProofCodeTreeDataProvider } from '../ui/treeDataProvider';
import { ProofCodeSidebarProvider, SidebarScopeMode } from '../ui/sidebarViewProvider';
import { ProofCodeWebviewPanel } from '../ui/webviewPanel';
import { AutoFixEngine } from '../fixer/autoFixEngine';

function getProofCodeEngine(): typeof ProofCodeEngineType {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('./proofCodeEngine').ProofCodeEngine;
}

function getProjectRulesEngine(): typeof ProjectRulesEngineType {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('./proofCodeEngine').ProjectRulesEngine;
}

let treeDataProvider: ProofCodeTreeDataProvider;
let sidebarProvider: ProofCodeSidebarProvider;
let statusBarItem: vscode.StatusBarItem;
let codeLensProvider: ProofCodeCodeLensProvider;
let diagnosticCollection: vscode.DiagnosticCollection;
let latestReport: VerificationReport | null = null;
let lastScopeMode: SidebarScopeMode = 'diff';
let lastActiveFileName: string | undefined;

function collectLiveEditorDiagnostics(workspaceRoot: string): {
  editorChecks: { typescript?: CheckResult; eslint?: CheckResult };
  editorRisks: RiskFinding[];
} {
  const editorRisks: RiskFinding[] = [];
  const editorChecks: { typescript?: CheckResult; eslint?: CheckResult } = {};

  if (typeof vscode.languages.getDiagnostics !== 'function') {
    return { editorChecks, editorRisks };
  }

  const allEntries = vscode.languages.getDiagnostics();
  const tsErrorLines: string[] = [];
  const lintErrorLines: string[] = [];
  const normRoot = path.resolve(workspaceRoot);

  for (const [uri, diags] of allEntries) {
    const filePath = uri?.fsPath;
    if (!filePath || !path.resolve(filePath).startsWith(normRoot)) continue;

    for (const d of diags) {
      if (d.source === 'ProofCode') continue;
      if (d.severity !== vscode.DiagnosticSeverity.Error) continue;

      const line = (d.range?.start?.line ?? 0) + 1;
      const src = (d.source || '').toLowerCase();
      const rel = path.relative(normRoot, filePath);

      if (src === 'ts' || src === 'typescript') {
        tsErrorLines.push(`${rel}:${line} — ${d.message}`);
        if (editorRisks.length < 10) {
          let snippetLine = '';
          try {
            if (fs.existsSync(filePath)) {
              const contentLines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
              snippetLine = contentLines[line - 1] || '';
            }
          } catch {
            // ignore snippet read errors
          }

          editorRisks.push({
            id: `PC-TSC-${filePath}-${line}-${editorRisks.length}`,
            ruleId: 'PC-TSC-001',
            category: 'quality',
            title: 'TypeScript Compilation Error',
            severity: 'HIGH',
            description: d.message,
            file: filePath,
            line,
            column: (d.range?.start?.character ?? 0) + 1,
            snippet: snippetLine,
            evidenceTrace: [
              {
                file: filePath,
                line,
                description: `Editor TypeScript check failed: ${d.message}`
              }
            ],
            recommendation:
              'Resolve the type error directly (avoid silencing with @ts-ignore or as any).'
          });
        }
      } else if (src === 'eslint') {
        lintErrorLines.push(`${rel}:${line} — ${d.message}`);
      }
    }
  }

  if (tsErrorLines.length > 0) {
    editorChecks.typescript = {
      name: 'TypeScript',
      status: 'FAIL',
      message: `${tsErrorLines.length} TypeScript compiler error(s) detected by editor`,
      details: tsErrorLines.slice(0, 25).join('\n')
    };
  } else {
    const activeDoc = vscode.window.activeTextEditor?.document;
    const isCodeDoc =
      activeDoc &&
      ['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(
        activeDoc.languageId
      );
    if (isCodeDoc) {
      editorChecks.typescript = {
        name: 'TypeScript',
        status: 'PASS',
        message: '0 TypeScript errors in open editor files.'
      };
    }
  }

  if (lintErrorLines.length > 0) {
    editorChecks.eslint = {
      name: 'ESLint',
      status: 'FAIL',
      message: `${lintErrorLines.length} ESLint error(s) detected by editor`,
      details: lintErrorLines.slice(0, 25).join('\n')
    };
  }

  return { editorChecks, editorRisks };
}

export function activate(context: vscode.ExtensionContext): void {
  // 1. Sidebar Webview & Overview Tree View
  sidebarProvider = new ProofCodeSidebarProvider(context.extensionUri);
  if (typeof vscode.window.registerWebviewViewProvider === 'function') {
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(ProofCodeSidebarProvider.viewType, sidebarProvider)
    );
  }

  treeDataProvider = new ProofCodeTreeDataProvider();
  vscode.window.registerTreeDataProvider('proofcode.views.overview', treeDataProvider);

  // 2. Status Bar Item
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.command = 'proofcode.openDashboard';
  statusBarItem.text = '$(shield) ProofCode';
  statusBarItem.tooltip = 'ProofCode Verification Studio: Click to open';
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  // 3. Diagnostics, CodeLens & Quick Fix Code Actions
  codeLensProvider = new ProofCodeCodeLensProvider();
  const codeLensDisposable = vscode.languages.registerCodeLensProvider(
    [
      { language: 'typescript' },
      { language: 'javascript' },
      { language: 'typescriptreact' },
      { language: 'javascriptreact' }
    ],
    codeLensProvider
  );
  diagnosticCollection = vscode.languages.createDiagnosticCollection('proofcode');

  const codeActionProvider = new ProofCodeCodeActionProvider();
  const codeActionDisposable = vscode.languages.registerCodeActionsProvider(
    [
      { language: 'typescript' },
      { language: 'javascript' },
      { language: 'typescriptreact' },
      { language: 'javascriptreact' }
    ],
    codeActionProvider,
    {
      providedCodeActionKinds: ProofCodeCodeActionProvider.providedCodeActionKinds
    }
  );

  context.subscriptions.push(codeLensDisposable, diagnosticCollection, codeActionDisposable);

  const getWorkspaceRoot = (): string | undefined => {
    return vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0
      ? vscode.workspace.workspaceFolders[0].uri.fsPath
      : undefined;
  };

  // Verification Runner
  const runVerification = async (
    quiet = false,
    forceRunLiveTests?: boolean,
    mode: SidebarScopeMode = lastScopeMode
  ): Promise<VerificationReport | null> => {
    const root = getWorkspaceRoot();
    if (!root) {
      if (!quiet) {
        vscode.window.showWarningMessage('ProofCode requires an open workspace folder.');
      }
      return null;
    }

    lastScopeMode = mode;

    let targetFiles: string[] | undefined;
    if (mode === 'file') {
      const activeFile = vscode.window.activeTextEditor?.document?.uri?.fsPath;
      if (!activeFile) {
        if (!quiet) {
          vscode.window.showWarningMessage('Open a TypeScript/JavaScript file to audit.');
        }
        return null;
      }
      targetFiles = [activeFile];
      lastActiveFileName = path.basename(activeFile);
    } else if (mode === 'diff') {
      lastActiveFileName = undefined;
    }

    const config = vscode.workspace.getConfiguration('proofcode');
    const runLiveTests =
      forceRunLiveTests !== undefined
        ? forceRunLiveTests
        : config.get<boolean>('runTestsOnVerify', false);
    const rulesFilePath = config.get<string>('rulesFilePath', '.proofcode/rules.md');

    const execute = async (): Promise<VerificationReport | null> => {
      try {
        const { editorChecks, editorRisks } = collectLiveEditorDiagnostics(root);

        const ProofCodeEngine = getProofCodeEngine();
        const engine = new ProofCodeEngine(root);
        const report = await engine.verify({
          runLiveTests,
          rulesFilePath,
          allFiles: mode === 'project',
          targetFiles,
          editorChecks: runLiveTests ? undefined : editorChecks,
          editorRisks: runLiveTests ? undefined : editorRisks
        });

        latestReport = report;
        treeDataProvider.setReport(report);
        sidebarProvider.setReport(report, mode, lastActiveFileName);

        // Update Diagnostics in Problems panel (skip duplicate PC-TSC-001 since VS Code already displays ts diagnostics)
        diagnosticCollection.clear();
        const fileDiagnosticsMap = new Map<string, vscode.Diagnostic[]>();

        for (const risk of report.risks) {
          if (risk.ruleId === 'PC-TSC-001') continue;

          const lineIdx = Math.max(0, risk.line - 1);
          const colIdx = Math.max(0, (risk.column || 1) - 1);
          const range = new vscode.Range(lineIdx, colIdx, lineIdx, colIdx + 40);
          const severity =
            risk.severity === 'HIGH'
              ? vscode.DiagnosticSeverity.Error
              : risk.severity === 'MEDIUM'
              ? vscode.DiagnosticSeverity.Warning
              : vscode.DiagnosticSeverity.Information;

          const diag = new vscode.Diagnostic(
            range,
            `[${risk.ruleId}] ${risk.title}: ${risk.description}`,
            severity
          );
          diag.source = 'ProofCode';
          diag.code = risk.ruleId;

          const list = fileDiagnosticsMap.get(risk.file) || [];
          list.push(diag);
          fileDiagnosticsMap.set(risk.file, list);
        }

        for (const rule of report.rules) {
          if (rule.status === 'VIOLATION' && rule.file) {
            const lineIdx = Math.max(0, (rule.line || 1) - 1);
            const range = new vscode.Range(lineIdx, 0, lineIdx, 40);
            const diag = new vscode.Diagnostic(
              range,
              `[${rule.rule.id}] Rule Violation: "${rule.rule.title}" - ${rule.detectedMessage || ''}`,
              vscode.DiagnosticSeverity.Error
            );
            diag.source = 'ProofCode';
            diag.code = rule.rule.id;

            const list = fileDiagnosticsMap.get(rule.file) || [];
            list.push(diag);
            fileDiagnosticsMap.set(rule.file, list);
          }
        }

        for (const [filePath, diags] of fileDiagnosticsMap.entries()) {
          const fullPath = path.isAbsolute(filePath) ? filePath : path.resolve(root, filePath);
          diagnosticCollection.set(vscode.Uri.file(fullPath), diags);
        }

        codeLensProvider.setReport(report);

        const score = report.score.total;
        const risksCount = report.risks.length;
        const isCleanEmpty =
          report.summary.filesChanged === 0 &&
          risksCount === 0 &&
          report.checks.typescript.status !== 'FAIL';

        if (isCleanEmpty) {
          statusBarItem.text = '$(shield) ProofCode: Ready';
          statusBarItem.tooltip = 'No uncommitted changes. Click to audit active file or project.';
        } else {
          const icon =
            report.verdict === 'READY_TO_SHIP'
              ? '$(pass)'
              : report.verdict === 'NEEDS_REVIEW'
              ? '$(warning)'
              : '$(error)';
          statusBarItem.text = `${icon} ProofCode: ${score}% (${risksCount} issues)`;
          statusBarItem.tooltip = `Verdict: ${report.verdict} | ${report.summary.filesChanged} files scanned, ${report.summary.symbolsAffected} symbols affected.`;
        }

        if (ProofCodeWebviewPanel.currentPanel) {
          ProofCodeWebviewPanel.currentPanel.setReport(report);
        }

        if (!quiet && !isCleanEmpty) {
          if (report.verdict === 'READY_TO_SHIP') {
            vscode.window.showInformationMessage(
              `ProofCode: Verification Passed (${score}%). Ready to ship!`
            );
          } else if (report.verdict === 'NEEDS_REVIEW') {
            vscode.window.showWarningMessage(
              `ProofCode: Score ${score}%. ${risksCount} issue(s) found — copy AI Fix Prompt to resolve.`
            );
          } else {
            vscode.window.showErrorMessage(
              `ProofCode: BLOCKED (${score}%). ${report.summary.highRiskCount} critical issue(s) detected.`
            );
          }
        }

        return report;
      } catch (err: unknown) {
        if (!quiet) {
          vscode.window.showErrorMessage(
            `ProofCode Verification Error: ${(err as Error).message}`
          );
        }
        return null;
      }
    };

    if (!quiet) {
      return vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title:
            mode === 'project'
              ? 'ProofCode: Auditing full project...'
              : mode === 'file'
              ? 'ProofCode: Auditing active file...'
              : 'ProofCode: Verifying change impact and AI risks...',
          cancellable: false
        },
        execute
      );
    } else {
      return execute();
    }
  };

  const verifyCmd = vscode.commands.registerCommand('proofcode.verifyChange', async () => {
    await runVerification(false, undefined, 'diff');
  });

  const verifyCurrentFileCmd = vscode.commands.registerCommand(
    'proofcode.verifyCurrentFile',
    async () => {
      await runVerification(false, undefined, 'file');
    }
  );

  const verifyProjectCmd = vscode.commands.registerCommand('proofcode.verifyProject', async () => {
    await runVerification(false, undefined, 'project');
  });

  const verifyWithLiveTestsCmd = vscode.commands.registerCommand(
    'proofcode.verifyWithLiveTests',
    async () => {
      await runVerification(false, true, lastScopeMode);
    }
  );

  const copyAiFixPromptCmd = vscode.commands.registerCommand(
    'proofcode.copyAiFixPrompt',
    async () => {
      if (!latestReport) {
        await runVerification(true, undefined, 'diff');
      }
      if (!latestReport) {
        vscode.window.showWarningMessage('Run ProofCode verification first.');
        return;
      }

      const prompt = AiPromptBuilder.buildFullFixPrompt(latestReport);
      await vscode.env.clipboard.writeText(prompt);
      vscode.window.showInformationMessage(
        '✨ Copied AI Fix Prompt! Paste it into Cursor, Antigravity, Claude, or Copilot Chat.'
      );
    }
  );

  const openDashboardCmd = vscode.commands.registerCommand('proofcode.openDashboard', async () => {
    if (!latestReport) {
      await runVerification(true, undefined, 'diff');
    }

    const root = getWorkspaceRoot();
    ProofCodeWebviewPanel.createOrShow(
      context.extensionUri,
      latestReport,
      async () => {
        await runVerification(false, undefined, 'diff');
      },
      async () => {
        if (root) {
          const ProjectRulesEngine = getProjectRulesEngine();
          const rulesEngine = new ProjectRulesEngine(root);
          const createdPath = await rulesEngine.initDefaultRulesFile();
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(createdPath));
          await vscode.window.showTextDocument(doc);
        }
      },
      async () => {
        await runVerification(false, true, lastScopeMode);
      },
      async () => {
        await runVerification(false, undefined, 'project');
      },
      async () => {
        await runVerification(false, undefined, 'file');
      }
    );
  });

  const initRulesCmd = vscode.commands.registerCommand('proofcode.initRules', async () => {
    const root = getWorkspaceRoot();
    if (!root) return;

    const ProjectRulesEngine = getProjectRulesEngine();
    const rulesEngine = new ProjectRulesEngine(root);
    const createdPath = await rulesEngine.initDefaultRulesFile();
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(createdPath));
    await vscode.window.showTextDocument(doc);
    vscode.window.showInformationMessage(`ProofCode: Initialized ${createdPath}`);
  });

  const openEvidenceCmd = vscode.commands.registerCommand(
    'proofcode.openEvidence',
    async (filePath: string, line: number) => {
      try {
        const root = getWorkspaceRoot() || '';
        const targetPath = path.isAbsolute(filePath) ? filePath : path.resolve(root, filePath);
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(targetPath));
        const editor = await vscode.window.showTextDocument(doc);
        const position = new vscode.Position(Math.max(0, line - 1), 0);
        editor.selection = new vscode.Selection(position, position);
        editor.revealRange(
          new vscode.Range(position, position),
          vscode.TextEditorRevealType.InCenter
        );
      } catch (err: unknown) {
        vscode.window.showErrorMessage(`Could not open file: ${(err as Error).message}`);
      }
    }
  );

  const exportReportCmd = vscode.commands.registerCommand('proofcode.exportReport', async () => {
    const root = getWorkspaceRoot();
    if (!root || !latestReport) {
      vscode.window.showWarningMessage('No report available to export. Run verification first.');
      return;
    }

    const md = ReportFormatter.toMarkdown(latestReport);
    const exportPath = path.join(root, '.proofcode', 'report.md');
    const dir = path.dirname(exportPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    fs.writeFileSync(exportPath, md, 'utf8');
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(exportPath));
    await vscode.window.showTextDocument(doc);
    vscode.window.showInformationMessage(`ProofCode: Verification report exported to ${exportPath}`);
  });

  const fixAllCmd = vscode.commands.registerCommand('proofcode.fixAll', async () => {
    const root = getWorkspaceRoot();
    if (!root) {
      vscode.window.showWarningMessage('ProofCode requires an open workspace folder.');
      return;
    }

    if (!latestReport || latestReport.risks.length === 0) {
      await runVerification(true, undefined, lastScopeMode);
    }

    if (!latestReport || latestReport.risks.length === 0) {
      vscode.window.showInformationMessage('ProofCode: No risks detected to auto-fix.');
      return;
    }

    try {
      const summary = AutoFixEngine.applyFixes(root, latestReport.risks, { dryRun: false });
      if (summary.totalFixesApplied > 0) {
        vscode.window.showInformationMessage(
          `🛠️ ProofCode: Auto-healed ${summary.totalFixesApplied} risk(s) across ${summary.filesModified} file(s)!`
        );
        await runVerification(false, undefined, lastScopeMode);
      } else {
        vscode.window.showInformationMessage(
          'ProofCode: Remaining issues require logic fixes — use "Copy AI Fix Prompt" to resolve with your AI assistant.'
        );
      }
    } catch (err: unknown) {
      vscode.window.showErrorMessage(`Auto-fix failed: ${(err as Error).message}`);
    }
  });

  const copySingleIssuePromptCmd = vscode.commands.registerCommand(
    'proofcode.copySingleIssuePrompt',
    async (findingId: string) => {
      if (!latestReport) return;
      const risk = latestReport.risks.find((r) => r.id === findingId);
      if (!risk) return;

      const prompt = AiPromptBuilder.buildSingleRiskPrompt(risk, latestReport.repoRoot);
      await vscode.env.clipboard.writeText(prompt);
      vscode.window.showInformationMessage(
        `✨ Copied AI Fix Prompt for ${risk.ruleId}! Paste into your AI chat.`
      );
    }
  );

  const fixSingleIssueCmd = vscode.commands.registerCommand(
    'proofcode.fixSingleIssue',
    async (filePath: string, line: number, ruleId: string, findingId?: string) => {
      const root = getWorkspaceRoot();
      if (!root) return;

      const risk = latestReport?.risks.find(
        (r) => (findingId && r.id === findingId) || (r.ruleId === ruleId && r.line === line)
      );
      const target = risk || { ruleId, file: filePath, line };
      const summary = AutoFixEngine.applyFixes(root, [target], { dryRun: false });
      if (summary.totalFixesApplied > 0) {
        vscode.window.showInformationMessage(`⚡ ProofCode: Applied auto-fix for [${ruleId}]`);
        await runVerification(true, undefined, lastScopeMode);
      } else {
        await vscode.commands.executeCommand('proofcode.openEvidence', filePath, line);
      }
    }
  );

  const ignoreRuleCmd = vscode.commands.registerCommand(
    'proofcode.ignoreRule',
    async (ruleId: string) => {
      const root = getWorkspaceRoot();
      if (!root || !ruleId) return;

      const configDir = path.join(root, '.proofcode');
      const configPath = path.join(configDir, 'config.json');
      try {
        if (!fs.existsSync(configDir)) {
          fs.mkdirSync(configDir, { recursive: true });
        }
        let parsed: { thresholds?: Record<string, unknown>; ignore?: string[]; rules?: Record<string, string> } = {};
        if (fs.existsSync(configPath)) {
          parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        }
        parsed.rules = parsed.rules || {};
        parsed.rules[ruleId] = 'off';
        fs.writeFileSync(configPath, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
        vscode.window.showInformationMessage(
          `🔕 ProofCode: Disabled rule '${ruleId}' in .proofcode/config.json`
        );
        await runVerification(true, undefined, lastScopeMode);
      } catch (err: unknown) {
        vscode.window.showErrorMessage(`Failed to ignore rule: ${(err as Error).message}`);
      }
    }
  );

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let lastExternalDiagSig = '';
  const scheduleAutoVerify = (delayMs = 1400) => {
    const config = vscode.workspace.getConfiguration('proofcode');
    if (!config.get<boolean>('autoVerifyOnSave', true)) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      runVerification(true, undefined, lastScopeMode).catch(() => {});
    }, delayMs);
  };

  const onSaveDisposable = vscode.workspace.onDidSaveTextDocument((doc) => {
    if (doc.fileName.includes('.git') || doc.fileName.includes('node_modules')) return;
    scheduleAutoVerify(400);
  });

  const disposables: vscode.Disposable[] = [
    verifyCmd,
    verifyCurrentFileCmd,
    verifyProjectCmd,
    verifyWithLiveTestsCmd,
    copyAiFixPromptCmd,
    copySingleIssuePromptCmd,
    fixSingleIssueCmd,
    ignoreRuleCmd,
    openDashboardCmd,
    fixAllCmd,
    initRulesCmd,
    openEvidenceCmd,
    exportReportCmd,
    onSaveDisposable
  ];

  // Auto-refresh when AI tools edit TypeScript/JS files directly on disk without saving via editor UI
  if (typeof vscode.workspace.createFileSystemWatcher === 'function') {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{ts,tsx,js,jsx,mjs,cjs}');
    const handleFsEvent = (uri: vscode.Uri) => {
      const p = (uri?.fsPath || '').replace(/\\/g, '/');
      if (
        p.includes('/node_modules/') ||
        p.includes('/.git/') ||
        p.includes('/dist/') ||
        p.includes('/.next/') ||
        p.includes('/.proofcode/')
      ) {
        return;
      }
      scheduleAutoVerify(1400);
    };
    watcher.onDidChange(handleFsEvent);
    watcher.onDidCreate(handleFsEvent);
    watcher.onDidDelete(handleFsEvent);
    disposables.push(watcher);
  }

  // Auto-refresh when editor TypeScript/ESLint error signature changes
  if (typeof vscode.languages.onDidChangeDiagnostics === 'function') {
    const diagListener = vscode.languages.onDidChangeDiagnostics(() => {
      const root = getWorkspaceRoot();
      if (!root) return;
      const { editorChecks } = collectLiveEditorDiagnostics(root);
      const sig = `${editorChecks.typescript?.status}:${editorChecks.typescript?.message || ''}|${editorChecks.eslint?.status}:${editorChecks.eslint?.message || ''}`;
      if (sig !== lastExternalDiagSig) {
        lastExternalDiagSig = sig;
        scheduleAutoVerify(1600);
      }
    });
    disposables.push(diagListener);
  }

  context.subscriptions.push(...disposables);

  setTimeout(() => {
    runVerification(true, undefined, 'diff').catch(() => {});
  }, 1000);
}

export function deactivate(): void {
  if (statusBarItem) {
    statusBarItem.dispose();
  }
  if (diagnosticCollection) {
    diagnosticCollection.dispose();
  }
}
