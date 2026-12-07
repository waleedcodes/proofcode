import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { VerificationReport } from '../types';
import { ReportFormatter } from '../engine/reportFormatter';
import { AiPromptBuilder } from '../engine/aiPromptBuilder';
import { ProofCodeCodeActionProvider } from './codeActionProvider';
import { AutoFixEngine } from '../fixer/autoFixEngine';

export class ProofCodeWebviewPanel {
  public static currentPanel: ProofCodeWebviewPanel | undefined;
  private readonly _panel: vscode.WebviewPanel;
  private readonly _extensionUri: vscode.Uri;
  private _disposables: vscode.Disposable[] = [];
  private _report: VerificationReport | null = null;
  private _onVerifyRequested: (() => Promise<void>) | null = null;
  private _onVerifyWithTestsRequested: (() => Promise<void>) | null = null;
  private _onVerifyProjectRequested: (() => Promise<void>) | null = null;
  private _onVerifyFileRequested: (() => Promise<void>) | null = null;
  private _onInitRulesRequested: (() => Promise<void>) | null = null;

  private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri) {
    this._panel = panel;
    this._extensionUri = extensionUri;

    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);

    this._panel.webview.onDidReceiveMessage(
      async (message) => {
        switch (message.type) {
          case 'verify':
            if (this._onVerifyRequested) {
              await this._onVerifyRequested();
            }
            break;
          case 'verifyWithTests':
            if (this._onVerifyWithTestsRequested) {
              await this._onVerifyWithTestsRequested();
            }
            break;
          case 'verifyProject':
            if (this._onVerifyProjectRequested) {
              await this._onVerifyProjectRequested();
            } else {
              await vscode.commands.executeCommand('proofcode.verifyProject');
            }
            break;
          case 'verifyFile':
            if (this._onVerifyFileRequested) {
              await this._onVerifyFileRequested();
            } else {
              await vscode.commands.executeCommand('proofcode.verifyCurrentFile');
            }
            break;
          case 'openEvidence':
            if (message.file && message.line) {
              await this.openFileAtLine(message.file, message.line);
            }
            break;
          case 'initRules':
            if (this._onInitRulesRequested) {
              await this._onInitRulesRequested();
            }
            break;
          case 'exportMarkdown':
            await vscode.commands.executeCommand('proofcode.exportReport');
            break;
          case 'copyPrSummary':
            if (this._report) {
              try {
                const md = ReportFormatter.toMarkdown(this._report);
                await vscode.env.clipboard.writeText(md);
                vscode.window.showInformationMessage('📋 ProofCode: PR Summary copied to clipboard!');
              } catch (err: unknown) {
                vscode.window.showErrorMessage(`Failed to copy PR summary: ${(err as Error).message}`);
              }
            }
            break;
          case 'copyAiPrompt':
            if (this._report) {
              try {
                const prompt = AiPromptBuilder.buildFullFixPrompt(this._report);
                await vscode.env.clipboard.writeText(prompt);
                vscode.window.showInformationMessage(
                  '✨ Copied AI Fix Prompt! Paste it into Cursor, Antigravity, Claude, or Copilot Chat.'
                );
              } catch (err: unknown) {
                vscode.window.showErrorMessage(`Failed to copy AI prompt: ${(err as Error).message}`);
              }
            }
            break;
          case 'copyIssuePrompt':
            if (this._report && message.id) {
              const risk = this._report.risks.find((r) => r.id === message.id);
              if (risk) {
                const prompt = AiPromptBuilder.buildSingleRiskPrompt(risk, this._report.repoRoot);
                await vscode.env.clipboard.writeText(prompt);
                vscode.window.showInformationMessage(
                  `✨ Copied AI Fix Prompt for ${risk.ruleId}! Paste into your AI chat.`
                );
              }
            }
            break;
          case 'copyBreakagePrompt':
            if (this._report && message.id) {
              const item = (this._report.breakageRisks || []).find((b) => b.id === message.id);
              if (item) {
                const prompt = AiPromptBuilder.buildBreakagePrompt(item, this._report.repoRoot);
                await vscode.env.clipboard.writeText(prompt);
                vscode.window.showInformationMessage(
                  `✨ Copied AI Fix Prompt for ${item.area}! Paste into your AI chat.`
                );
              }
            }
            break;
          case 'copyTestPrompt':
            if (this._report) {
              const prompt = AiPromptBuilder.buildTestPrompt(this._report);
              await vscode.env.clipboard.writeText(prompt);
              vscode.window.showInformationMessage(
                '✨ Copied AI Test Generation Prompt! Paste into your AI chat.'
              );
            }
            break;
          case 'applyQuickFix':
            if (message.file && message.line && message.ruleId) {
              try {
                await this.applyQuickFixAtLine(message.file, message.line, message.ruleId, message.id);
              } catch (err: unknown) {
                vscode.window.showErrorMessage(`Failed to apply quick fix: ${(err as Error).message}`);
              }
            }
            break;
          case 'autoFixAll':
            await this.handleAutoFixAll();
            break;
          case 'ignoreRule':
            if (message.ruleId) {
              await vscode.commands.executeCommand('proofcode.ignoreRule', message.ruleId);
            }
            break;
        }
      },
      null,
      this._disposables
    );
  }

  public getExtensionUri(): vscode.Uri {
    return this._extensionUri;
  }

  public static createOrShow(
    extensionUri: vscode.Uri,
    report: VerificationReport | null,
    onVerify: () => Promise<void>,
    onInitRules: () => Promise<void>,
    onVerifyWithTests?: () => Promise<void>,
    onVerifyProject?: () => Promise<void>,
    onVerifyFile?: () => Promise<void>
  ): ProofCodeWebviewPanel {
    const column = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : undefined;

    if (ProofCodeWebviewPanel.currentPanel) {
      ProofCodeWebviewPanel.currentPanel._panel.reveal(column);
      ProofCodeWebviewPanel.currentPanel._onVerifyRequested = onVerify;
      ProofCodeWebviewPanel.currentPanel._onInitRulesRequested = onInitRules;
      ProofCodeWebviewPanel.currentPanel._onVerifyWithTestsRequested = onVerifyWithTests ?? null;
      ProofCodeWebviewPanel.currentPanel._onVerifyProjectRequested = onVerifyProject ?? null;
      ProofCodeWebviewPanel.currentPanel._onVerifyFileRequested = onVerifyFile ?? null;
      ProofCodeWebviewPanel.currentPanel.setReport(report);
      return ProofCodeWebviewPanel.currentPanel;
    }

    const panel = vscode.window.createWebviewPanel(
      'proofcodeDashboard',
      'ProofCode Studio',
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'resources')]
      }
    );

    ProofCodeWebviewPanel.currentPanel = new ProofCodeWebviewPanel(panel, extensionUri);
    ProofCodeWebviewPanel.currentPanel._onVerifyRequested = onVerify;
    ProofCodeWebviewPanel.currentPanel._onInitRulesRequested = onInitRules;
    ProofCodeWebviewPanel.currentPanel._onVerifyWithTestsRequested = onVerifyWithTests ?? null;
    ProofCodeWebviewPanel.currentPanel._onVerifyProjectRequested = onVerifyProject ?? null;
    ProofCodeWebviewPanel.currentPanel._onVerifyFileRequested = onVerifyFile ?? null;
    ProofCodeWebviewPanel.currentPanel.setReport(report);

    return ProofCodeWebviewPanel.currentPanel;
  }

  public setReport(report: VerificationReport | null): void {
    this._report = report;
    this._panel.webview.html = this._getHtmlForWebview(report);
  }

  private async openFileAtLine(filePath: string, line: number): Promise<void> {
    try {
      const fullPath = path.isAbsolute(filePath)
        ? filePath
        : path.resolve(this._report?.repoRoot || '', filePath);
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(fullPath));
      const editor = await vscode.window.showTextDocument(doc);
      const position = new vscode.Position(Math.max(0, line - 1), 0);
      editor.selection = new vscode.Selection(position, position);
      editor.revealRange(
        new vscode.Range(position, position),
        vscode.TextEditorRevealType.InCenter
      );
    } catch (err: unknown) {
      vscode.window.showErrorMessage(`Failed to open evidence file: ${(err as Error).message}`);
    }
  }

  private async applyQuickFixAtLine(
    filePath: string,
    line: number,
    ruleId: string,
    findingId?: string
  ): Promise<void> {
    try {
      const fullPath = path.isAbsolute(filePath)
        ? filePath
        : path.resolve(this._report?.repoRoot || '', filePath);
      const uri = vscode.Uri.file(fullPath);
      const doc = await vscode.workspace.openTextDocument(uri);
      const lineIdx = Math.max(0, line - 1);
      const docLine = doc.lineAt(lineIdx);
      const range = docLine.range;

      const matchingRisk = this._report?.risks.find(
        (r) => (findingId && r.id === findingId) || (r.ruleId === ruleId && r.line === line)
      );

      const diag = new vscode.Diagnostic(
        range,
        matchingRisk ? `[${ruleId}] ${matchingRisk.title}` : `[${ruleId}] ProofCode Risk`,
        vscode.DiagnosticSeverity.Warning
      );
      diag.source = 'ProofCode';
      diag.code = ruleId;

      const provider = new ProofCodeCodeActionProvider();
      const actions = provider.provideCodeActions(
        doc,
        range,
        { diagnostics: [diag], triggerKind: vscode.CodeActionTriggerKind.Invoke, only: undefined },
        new vscode.CancellationTokenSource().token
      );

      if (actions.length > 0 && actions[0].edit) {
        await vscode.workspace.applyEdit(actions[0].edit);
        await doc.save();
        vscode.window.showInformationMessage(`⚡ ProofCode: Applied quick fix for [${ruleId}]`);
        if (this._onVerifyRequested) {
          await this._onVerifyRequested();
        }
        return;
      }

      if (this._report && AutoFixEngine.isRuleFixable(ruleId)) {
        const target = matchingRisk || { ruleId, file: fullPath, line };
        const summary = AutoFixEngine.applyFixes(this._report.repoRoot, [target], {
          dryRun: false
        });
        if (summary.totalFixesApplied > 0) {
          vscode.window.showInformationMessage(`⚡ ProofCode: Applied auto-fix for [${ruleId}]`);
          if (this._onVerifyRequested) {
            await this._onVerifyRequested();
          }
          return;
        }
      }

      await this.openFileAtLine(filePath, line);
      vscode.window.showInformationMessage(`Opened ${path.basename(filePath)}:${line} to review fix.`);
    } catch (err: unknown) {
      vscode.window.showErrorMessage(`Failed to apply quick fix: ${(err as Error).message}`);
    }
  }

  private async handleAutoFixAll(): Promise<void> {
    if (!this._report || this._report.risks.length === 0) {
      vscode.window.showInformationMessage('ProofCode: No risks detected to auto-fix.');
      return;
    }

    try {
      const summary = AutoFixEngine.applyFixes(
        this._report.repoRoot,
        this._report.risks,
        { dryRun: false }
      );

      if (summary.totalFixesApplied > 0) {
        vscode.window.showInformationMessage(
          `🛠️ ProofCode: Auto-healed ${summary.totalFixesApplied} risk(s) across ${summary.filesModified} file(s)!`
        );
        if (this._onVerifyRequested) {
          await this._onVerifyRequested();
        }
      } else {
        vscode.window.showInformationMessage(
          'ProofCode: Use "Copy AI Fix Prompt" to let your AI assistant fix the remaining logic/compiler issues.'
        );
      }
    } catch (err: unknown) {
      vscode.window.showErrorMessage(`Auto-fix failed: ${(err as Error).message}`);
    }
  }

  public dispose(): void {
    ProofCodeWebviewPanel.currentPanel = undefined;
    this._panel.dispose();
    while (this._disposables.length) {
      const x = this._disposables.pop();
      if (x) {
        x.dispose();
      }
    }
  }

  private _getHtmlForWebview(report: VerificationReport | null): string {
    const score = report?.score.total ?? 0;
    const verdict = report?.verdict ?? 'NEEDS_REVIEW';
    const summary = report?.summary ?? {
      filesChanged: 0,
      linesAdded: 0,
      linesDeleted: 0,
      symbolsAffected: 0,
      apiRoutesAffected: 0,
      testsAdded: 0,
      testsAffected: 0,
      highRiskCount: 0,
      mediumRiskCount: 0,
      lowRiskCount: 0
    };

    const risks = report?.risks ?? [];
    const impact = report?.impact;
    const rules = report?.rules ?? [];
    const checks = report?.checks;
    const breakage = report?.breakageRisks ?? [];

    const tsFailed = checks?.typescript.status === 'FAIL';
    const testsFailed = checks?.unitTests.status === 'FAIL';
    const isEmptyCleanDiff = Boolean(
      report && summary.filesChanged === 0 && risks.length === 0 && !tsFailed && !testsFailed
    );

    const fixableCount = risks.filter((r) => AutoFixEngine.isRuleFixable(r.ruleId)).length;
    const blockingCount = risks.filter((r) => r.severity === 'HIGH').length;
    const warningCount = risks.filter((r) => r.severity === 'MEDIUM').length;
    const hasAnyActionable =
      risks.length > 0 || tsFailed || testsFailed || rules.some((r) => r.status === 'VIOLATION');

    const verdictText = isEmptyCleanDiff
      ? 'CLEAN WORKSPACE'
      : verdict === 'READY_TO_SHIP'
      ? 'READY TO SHIP'
      : verdict === 'NEEDS_REVIEW'
      ? 'NEEDS REVIEW'
      : 'BLOCKED';

    const verdictColor = isEmptyCleanDiff
      ? '#38BDF8'
      : verdict === 'READY_TO_SHIP'
      ? '#10B981'
      : verdict === 'NEEDS_REVIEW'
      ? '#F59E0B'
      : '#EF4444';

    let heroSubtitle = 'Run a scan to inspect your AI-generated changes.';
    if (report) {
      if (isEmptyCleanDiff) {
        heroSubtitle =
          'Your git working tree has no uncommitted diff. Audit your active file or scan the full repository.';
      } else if (verdict === 'READY_TO_SHIP') {
        heroSubtitle = `Verified ${summary.filesChanged} changed file(s) with 0 blocking AI defects or security vulnerabilities.`;
      } else if (verdict === 'NEEDS_REVIEW') {
        heroSubtitle = `Found ${risks.length} finding(s) across ${summary.filesChanged} file(s). Copy the AI fix prompt to resolve cleanly in seconds.`;
      } else {
        heroSubtitle = `Found ${blockingCount} blocking issue(s)${tsFailed ? ' and compiler errors' : ''}. Fix before committing or deploying.`;
      }
    }

    const relPath = (p: string): string => {
      if (!p) return '';
      return report?.repoRoot && path.isAbsolute(p) ? path.relative(report.repoRoot, p) : p;
    };

    const previewFix = (r: { ruleId: string; file: string; line: number; snippet?: string; description?: string }): { before: string; after: string } | null => {
      if (!AutoFixEngine.isRuleFixable(r.ruleId)) return null;
      try {
        const full = path.isAbsolute(r.file) ? r.file : path.resolve(report?.repoRoot || '', r.file);
        if (!fs.existsSync(full)) return null;
        const content = fs.readFileSync(full, 'utf8');
        const res = AutoFixEngine.fixContent(full, content, [
          { ruleId: r.ruleId, file: full, line: r.line, snippet: r.snippet, description: r.description }
        ]);
        if (res.appliedFixes.length > 0) {
          return {
            before: res.appliedFixes[0].before.trim(),
            after: res.appliedFixes[0].after.trim()
          };
        }
      } catch {
        // ignore preview read failures
      }
      return null;
    };

    const deductions = report?.score.deductions ?? [];

    const checkItems = checks
      ? [
          { key: 'typescript', data: checks.typescript, label: 'TypeScript Compiler' },
          { key: 'eslint', data: checks.eslint, label: 'ESLint Static Linter' },
          { key: 'unitTests', data: checks.unitTests, label: 'Unit & Targeted Tests' },
          { key: 'build', data: checks.build, label: 'Production Build' }
        ]
      : [];

    const radius = 54;
    const circumference = 2 * Math.PI * radius;
    const dashOffset = isEmptyCleanDiff ? 0 : circumference - (circumference * score) / 100;

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ProofCode Change Verification</title>
  <style>
:root{--bg:#080C14;--surface:#0F1624;--border:rgba(255,255,255,.08);--border-strong:rgba(255,255,255,.16);--accent:#00E599;--accent-glow:rgba(0,229,153,.2);--danger:#EF4444;--danger-bg:rgba(239,68,68,.12);--warning:#F59E0B;--warning-bg:rgba(245,158,11,.12);--success:#10B981;--success-bg:rgba(16,185,129,.12);--info:#38BDF8;--text:#F8FAFC;--text-secondary:#CBD5E1;--text-muted:#94A3B8;--code-bg:#04070D;--font:-apple-system,BlinkMacSystemFont,'Inter','Segoe UI',Roboto,sans-serif;--mono:'JetBrains Mono','Fira Code',ui-monospace,SFMono-Regular,Menlo,monospace}
*{box-sizing:border-box;margin:0;padding:0}
body{background:radial-gradient(ellipse 80% 45% at 50% -10%,rgba(0,229,153,.08),transparent),radial-gradient(ellipse 60% 40% at 95% 0%,rgba(56,189,248,.07),transparent),var(--bg);color:var(--text);font-family:var(--font);font-size:13px;line-height:1.5;padding:20px 24px 40px;max-width:1280px;margin:0 auto}
.topbar{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border)}
.brand{display:flex;align-items:center;gap:12px}
.brand-logo{width:34px;height:34px;background:linear-gradient(135deg,#00E599 0%,#38BDF8 100%);border-radius:9px;display:flex;align-items:center;justify-content:center;box-shadow:0 0 20px var(--accent-glow);flex-shrink:0}
.brand-title{font-size:18px;font-weight:800;letter-spacing:-.4px;display:flex;align-items:center;gap:8px}
.branch-pill{font-size:11px;font-weight:600;font-family:var(--mono);color:var(--text-muted);background:rgba(255,255,255,.05);border:1px solid var(--border);padding:2px 8px;border-radius:999px}
.brand-tagline{font-size:11px;color:var(--text-muted)}
.topbar-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 13px;border-radius:7px;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;border:1px solid transparent;font-family:inherit;transition:all .14s ease}
.btn:hover{transform:translateY(-1px);filter:brightness(1.06)}
.btn:active{transform:translateY(0)}
.btn-ai{background:linear-gradient(135deg,#00E599 0%,#38BDF8 100%);color:#030712;font-weight:700;box-shadow:0 4px 16px rgba(0,229,153,.25)}
.btn-heal{background:linear-gradient(135deg,#8B5CF6 0%,#6366F1 100%);color:#FFF;box-shadow:0 4px 14px rgba(139,92,246,.25)}
.btn-primary{background:var(--accent);color:#030712;font-weight:700}
.btn-secondary{background:rgba(255,255,255,.05);border-color:var(--border);color:var(--text)}
.btn-secondary:hover{background:rgba(255,255,255,.09);border-color:var(--border-strong)}
.btn-ghost{background:transparent;border-color:var(--border);color:var(--text-muted);padding:6px 10px;font-size:11.5px}
.btn-ghost:hover{color:var(--text);background:rgba(255,255,255,.04)}
.btn-sm{padding:5px 10px;font-size:11px;border-radius:6px}
.hero-card{background:linear-gradient(180deg,rgba(21,30,48,.9) 0%,rgba(15,22,36,.95) 100%);border:1px solid var(--border);border-radius:14px;padding:20px;margin-bottom:20px;display:grid;grid-template-columns:minmax(260px,340px) 1fr;gap:24px;align-items:center}
.verdict-panel{display:flex;align-items:center;gap:18px;padding-right:16px;border-right:1px solid var(--border)}
.gauge-wrap{position:relative;width:118px;height:118px;flex-shrink:0}
.gauge-svg{width:118px;height:118px;transform:rotate(-90deg)}
.gauge-bg{fill:none;stroke:rgba(255,255,255,.07);stroke-width:9}
.gauge-fill{fill:none;stroke:${verdictColor};stroke-width:9;stroke-linecap:round;stroke-dasharray:${circumference};stroke-dashoffset:${dashOffset};transition:stroke-dashoffset .7s ease-out}
.gauge-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
.gauge-num{font-size:26px;font-weight:800;font-variant-numeric:tabular-nums;letter-spacing:-.5px}
.gauge-sub{font-size:9px;text-transform:uppercase;letter-spacing:.8px;color:var(--text-muted)}
.verdict-badge{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:10.5px;font-weight:800;letter-spacing:.6px;background:${verdictColor}1F;color:${verdictColor};border:1px solid ${verdictColor}55;margin-bottom:8px}
.verdict-summary{font-size:12.5px;color:var(--text-secondary);line-height:1.45}
.hero-right{display:flex;flex-direction:column;gap:14px}
.ai-command-bar{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.kpi-grid{display:grid;grid-template-columns:repeat(4,minmax(110px,1fr));gap:10px}
.kpi{background:rgba(255,255,255,.025);border:1px solid var(--border);border-radius:9px;padding:10px 12px}
.kpi-label{font-size:10.5px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.4px;margin-bottom:3px}
.kpi-val{font-size:20px;font-weight:800;font-variant-numeric:tabular-nums}
.kpi-sub{font-size:11px;color:var(--text-muted);margin-top:2px}
@media(max-width:880px){.hero-card{grid-template-columns:1fr;gap:16px}.verdict-panel{border-right:none;border-bottom:1px solid var(--border);padding-right:0;padding-bottom:14px}.kpi-grid{grid-template-columns:repeat(2,1fr)}}
.tabs{display:flex;gap:4px;overflow-x:auto;border-bottom:1px solid var(--border);margin-bottom:18px}
.tab{padding:10px 14px;font-size:12.5px;font-weight:600;color:var(--text-muted);cursor:pointer;white-space:nowrap;border-bottom:2px solid transparent;transition:color .15s ease}
.tab:hover{color:var(--text)}
.tab.active{color:var(--accent);border-bottom-color:var(--accent)}
.tab-badge{display:inline-block;padding:1px 7px;border-radius:999px;font-size:10.5px;margin-left:5px;background:rgba(255,255,255,.08);color:var(--text-secondary)}
.tab-badge.danger{background:var(--danger-bg);color:var(--danger)}
.tab-pane{display:none}
.tab-pane.active{display:block}
.impact-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:10px 12px;margin-bottom:14px}
.impact-search-box{flex:1;min-width:190px}
.impact-search-input{width:100%;background:var(--code-bg);border:1px solid var(--border-strong);border-radius:7px;padding:7px 11px;color:var(--text);font-size:12px;outline:none}
.impact-search-input:focus{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-glow)}
.impact-filter-pills{display:flex;flex-wrap:wrap;gap:6px}
.filter-pill{background:rgba(255,255,255,.05);border:1px solid var(--border);color:var(--text-muted);border-radius:999px;padding:5px 11px;font-size:11px;cursor:pointer;font-weight:600;transition:all .15s ease}
.filter-pill:hover{color:var(--text);background:rgba(255,255,255,.09)}
.filter-pill.active{background:rgba(0,229,153,.14);border-color:var(--accent);color:var(--accent)}
.filter-pill.danger.active{background:var(--danger-bg);border-color:var(--danger);color:var(--danger)}
.card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:18px}
.risk-card{background:var(--surface);border:1px solid var(--border);border-radius:11px;padding:16px;margin-bottom:12px;transition:border-color .15s ease}
.risk-card:hover{border-color:var(--border-strong)}
.risk-card.high{border-left:3.5px solid var(--danger)}
.risk-card.medium{border-left:3.5px solid var(--warning)}
.risk-card.low{border-left:3.5px solid var(--info)}
.risk-header{display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:10px;margin-bottom:8px}
.risk-title-wrap{display:flex;align-items:center;flex-wrap:wrap;gap:7px}
.severity-tag{font-size:10px;font-weight:700;padding:2px 7px;border-radius:5px;text-transform:uppercase;letter-spacing:.4px}
.severity-tag.high{background:var(--danger-bg);color:var(--danger);border:1px solid rgba(239,68,68,.35)}
.severity-tag.medium{background:var(--warning-bg);color:var(--warning);border:1px solid rgba(245,158,11,.35)}
.severity-tag.low{background:var(--success-bg);color:var(--success);border:1px solid rgba(16,185,129,.35)}
.cat-tag{font-size:10px;font-weight:700;padding:2px 7px;border-radius:5px;background:rgba(56,189,248,.12);color:#7DD3FC;border:1px solid rgba(56,189,248,.25)}
.cat-tag.ai{background:rgba(139,92,246,.14);color:#C4B5FD;border-color:rgba(139,92,246,.3)}
.cat-tag.compiler{background:rgba(239,68,68,.14);color:#FCA5A5;border-color:rgba(239,68,68,.3)}
.cat-tag.security{background:rgba(245,158,11,.14);color:#FCD34D;border-color:rgba(245,158,11,.3)}
.cat-tag.breaking{background:rgba(236,72,153,.14);color:#F9A8D4;border-color:rgba(236,72,153,.3)}
.rule-code{font-family:var(--mono);font-size:10.5px;color:var(--text-muted)}
.risk-title{font-size:14px;font-weight:700;color:var(--text)}
.risk-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.risk-desc{color:var(--text-secondary);font-size:12.5px;margin-bottom:10px}
.code-preview{background:var(--code-bg);border:1px solid var(--border);border-radius:7px;padding:10px 12px;margin:8px 0;font-family:var(--mono);font-size:11.5px;color:#E2E8F0;overflow-x:auto;white-space:pre-wrap}
.evidence-path{background:rgba(255,255,255,.02);border:1px solid var(--border);border-radius:7px;padding:8px 12px;margin:8px 0;font-family:var(--mono);font-size:11px;color:var(--text-muted);white-space:pre-wrap}
.recommendation-box{font-size:12px;color:var(--text-secondary);background:rgba(0,229,153,.05);padding:8px 12px;border-radius:7px;border-left:3px solid var(--accent);margin-top:8px}
.deductions-wrap{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}
.deduction-chip{font-size:10.5px;padding:2px 7px;border-radius:5px;background:rgba(239,68,68,.1);color:#FCA5A5;border:1px solid rgba(239,68,68,.25)}
.fix-diff{background:var(--code-bg);border:1px solid rgba(139,92,246,.35);border-radius:7px;padding:8px 10px;margin:8px 0;font-family:var(--mono);font-size:11px;overflow-x:auto}
.fix-diff-title{font-size:10px;font-weight:700;color:#C4B5FD;text-transform:uppercase;letter-spacing:.5px;margin-bottom:4px}
.diff-del{color:#FCA5A5;background:rgba(239,68,68,.12);display:block;padding:2px 5px;border-radius:3px;white-space:pre-wrap}
.diff-add{color:#6EE7B7;background:rgba(16,185,129,.12);display:block;padding:2px 5px;border-radius:3px;margin-top:2px;white-space:pre-wrap}
.blast-symbol-card{background:var(--surface);border:1px solid var(--border);border-radius:11px;padding:16px;margin-bottom:12px}
.blast-header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding-bottom:10px;margin-bottom:10px;border-bottom:1px solid var(--border)}
.blast-symbol-info{display:flex;align-items:center;gap:10px}
.symbol-glyph{width:28px;height:28px;border-radius:7px;background:rgba(0,229,153,.14);color:var(--accent);display:flex;align-items:center;justify-content:center;font-weight:800;font-family:var(--mono)}
.symbol-name-text{font-size:13.5px;font-weight:700;font-family:var(--mono)}
.symbol-kind-tag{font-size:10px;color:var(--text-muted);background:rgba(255,255,255,.06);padding:2px 6px;border-radius:4px;text-transform:uppercase}
.blast-metrics{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.metric-chip{font-size:11px;padding:3px 8px;border-radius:5px;background:rgba(255,255,255,.04);border:1px solid var(--border);color:var(--text-secondary)}
.metric-chip.warn{background:var(--warning-bg);color:var(--warning);border-color:rgba(245,158,11,.35)}
.blast-tree-container{padding-left:18px;margin-left:12px;border-left:2px dashed rgba(0,229,153,.25)}
.blast-caller-node{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;background:rgba(255,255,255,.025);border:1px solid var(--border);border-radius:8px;padding:8px 12px;margin:7px 0}
.blast-caller-node.untested{border-left:3px solid var(--warning)}
.blast-caller-node.tested{border-left:3px solid var(--success)}
.caller-details{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.caller-name{font-family:var(--mono);font-weight:600;font-size:12.5px}
.caller-file{font-size:11px;color:var(--text-muted);background:rgba(255,255,255,.04);padding:2px 6px;border-radius:4px}
.tag-tested{font-size:10.5px;font-weight:600;color:var(--success);background:var(--success-bg);border:1px solid rgba(16,185,129,.3);padding:2px 7px;border-radius:4px}
.tag-untested{font-size:10.5px;font-weight:600;color:var(--warning);background:var(--warning-bg);border:1px solid rgba(245,158,11,.3);padding:2px 7px;border-radius:4px}
.routes-section-card{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px 16px;margin-top:12px}
.route-item-row{display:flex;align-items:center;justify-content:space-between;padding:7px 0;border-bottom:1px solid var(--border)}
.route-item-row:last-child{border-bottom:none}
.route-badge{font-size:10px;font-weight:700;padding:2px 6px;border-radius:4px;background:rgba(56,189,248,.16);color:#7DD3FC;margin-right:8px}
.checks-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
@media(max-width:720px){.checks-grid{grid-template-columns:1fr}}
.check-card{background:var(--surface);border:1px solid var(--border);border-radius:11px;padding:16px}
.check-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
.check-pre{background:var(--code-bg);border:1px solid var(--border);padding:10px;border-radius:7px;font-family:var(--mono);font-size:11px;white-space:pre-wrap;word-break:break-word;margin-top:8px;max-height:220px;overflow-y:auto}
.rules-table{width:100%;border-collapse:collapse}
.rules-table th,.rules-table td{padding:11px 12px;text-align:left;border-bottom:1px solid var(--border)}
.rules-table th{color:var(--text-muted);font-size:11px;text-transform:uppercase;letter-spacing:.5px}
.empty-state{text-align:center;padding:40px 24px;color:var(--text-muted)}
.empty-state h3{color:var(--text);font-size:16px;margin-bottom:6px}
.empty-actions{display:flex;justify-content:center;flex-wrap:wrap;gap:10px;margin-top:18px}
  </style>
</head>
<body>

  <header class="topbar">
    <div class="brand">
      <div class="brand-logo">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#030712" stroke-width="2.5">
          <path d="M12 2L4 5v6.09c0 5.05 3.41 9.76 8 10.91 4.59-1.15 8-5.86 8-10.91V5l-8-3z"/>
          <path d="m9 12 2 2 4-4"/>
        </svg>
      </div>
      <div>
        <div class="brand-title">
          ProofCode
          ${report?.branch ? `<span class="branch-pill">${escapeHtml(report.branch)}</span>` : ''}
        </div>
        <div class="brand-tagline">AI writes code. ProofCode verifies &amp; prepares fixes before you ship.</div>
      </div>
    </div>

    <div class="topbar-actions">
      <button id="btn-verify" class="btn btn-primary">⚡ Verify Diff</button>
      <button id="btn-run-tests" class="btn btn-secondary">🧪 Run Live Tests</button>
      <button id="btn-copy-pr" class="btn btn-ghost">📋 Copy PR Summary</button>
      <button id="btn-export" class="btn btn-ghost">📄 Export</button>
      <button id="btn-init-rules" class="btn btn-ghost">⚙️ Rules</button>
    </div>
  </header>

  <section class="hero-card">
    <div class="verdict-panel">
      <div class="gauge-wrap">
        <svg class="gauge-svg" viewBox="0 0 128 128">
          <circle class="gauge-bg" cx="64" cy="64" r="${radius}"></circle>
          <circle class="gauge-fill" cx="64" cy="64" r="${radius}"></circle>
        </svg>
        <div class="gauge-center">
          <div class="gauge-num">${isEmptyCleanDiff ? '—' : `${score}%`}</div>
          <div class="gauge-sub">${isEmptyCleanDiff ? 'No Diff' : 'Score'}</div>
        </div>
      </div>
      <div>
        <div class="verdict-badge">${verdictText}</div>
        <p class="verdict-summary">${escapeHtml(heroSubtitle)}</p>
        ${
          deductions.length > 0
            ? `<div class="deductions-wrap">${deductions
                .slice(0, 4)
                .map((d) => `<span class="deduction-chip">-${d.amount} pts: ${escapeHtml(d.reason)}</span>`)
                .join('')}</div>`
            : ''
        }
      </div>
    </div>

    <div class="hero-right">
      <div class="ai-command-bar">
        ${
          hasAnyActionable
            ? `<button id="btn-copy-ai" class="btn btn-ai">✨ Copy AI Fix Prompt (${risks.length + (tsFailed ? 1 : 0) + (testsFailed ? 1 : 0)} issues)</button>`
            : ''
        }
        ${
          fixableCount > 0
            ? `<button id="btn-autofix" class="btn btn-heal">🛠️ Auto-Fix Safe Issues (${fixableCount})</button>`
            : ''
        }
        <button id="btn-verify-file" class="btn btn-secondary">🔍 Audit Active File</button>
        <button id="btn-verify-project" class="btn btn-secondary">🚀 Audit Full Project</button>
      </div>

      <div class="kpi-grid">
        <div class="kpi">
          <div class="kpi-label">Files Scanned</div>
          <div class="kpi-val">${summary.filesChanged}</div>
          <div class="kpi-sub" style="color: var(--accent);">+${summary.linesAdded} / -${summary.linesDeleted} lines</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Blast Radius</div>
          <div class="kpi-val">${summary.symbolsAffected}</div>
          <div class="kpi-sub">${impact?.totalCallersCount ?? 0} callers · ${summary.apiRoutesAffected} routes</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Blockers / Med</div>
          <div class="kpi-val" style="color: ${blockingCount > 0 ? 'var(--danger)' : warningCount > 0 ? 'var(--warning)' : 'var(--success)'};">
            ${blockingCount} / ${warningCount}
          </div>
          <div class="kpi-sub">${fixableCount} auto-fixable</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Compiler &amp; Tests</div>
          <div class="kpi-val" style="font-size: 14px; padding-top: 4px; color: ${tsFailed || testsFailed ? 'var(--danger)' : checks?.typescript.status === 'PASS' ? 'var(--success)' : 'var(--text-secondary)'};">
            TS: ${checks?.typescript.status ?? 'SKIPPED'}
          </div>
          <div class="kpi-sub">Tests: ${checks?.unitTests.status ?? 'SKIPPED'}</div>
        </div>
      </div>
    </div>
  </section>

  <nav class="tabs">
    <div class="tab active" data-tab="tab-risks" id="tab-btn-risks">
      Issues &amp; Fixes <span class="tab-badge ${blockingCount > 0 ? 'danger' : ''}">${risks.length}</span>
    </div>
    <div class="tab" data-tab="tab-breakage" id="tab-btn-breakage">
      💥 What Could Break <span class="tab-badge ${breakage.some((b) => b.severity === 'HIGH') ? 'danger' : ''}">${breakage.length}</span>
    </div>
    <div class="tab" data-tab="tab-impact" id="tab-btn-impact">
      Impact Analysis <span class="tab-badge">${summary.symbolsAffected}</span>
    </div>
    <div class="tab" data-tab="tab-checks" id="tab-btn-checks">
      Checks &amp; Tests <span class="tab-badge ${tsFailed || testsFailed ? 'danger' : ''}">${tsFailed || testsFailed ? 'FAIL' : checks?.typescript.status ?? 'IDLE'}</span>
    </div>
    <div class="tab" data-tab="tab-rules" id="tab-btn-rules">
      Project Rules <span class="tab-badge">${rules.length}</span>
    </div>
  </nav>

  <section class="tab-pane active" id="tab-risks">
    ${
      isEmptyCleanDiff
        ? `<div class="card empty-state">
             <h3>Workspace Git Tree Is Clean</h3>
             <p>No uncommitted edits detected yet. Want to verify code you already committed or generated?</p>
             <div class="empty-actions">
               <button class="btn btn-primary empty-audit-file">🔍 Audit Active File</button>
               <button class="btn btn-secondary empty-audit-project">🚀 Scan Full Project</button>
             </div>
           </div>`
        : risks.length === 0
        ? `<div class="card empty-state">
             <h3>✅ Clean Verification — Ready to Ship</h3>
             <p>No AI stubs, broken imports, hardcoded secrets, SQL injection, or type bypasses detected in changed code.</p>
           </div>`
        : `
      <div class="impact-toolbar">
        <div class="impact-search-box">
          <input type="text" id="risk-search" class="impact-search-input" placeholder="🔍 Filter issues by file, rule, or keyword..." />
        </div>
        <div class="impact-filter-pills">
          <button class="filter-pill risk-filter-pill active" data-risk-filter="all">All (${risks.length})</button>
          <button class="filter-pill danger risk-filter-pill" data-risk-filter="HIGH">🔴 Blockers (${blockingCount})</button>
          <button class="filter-pill risk-filter-pill" data-risk-filter="MEDIUM">🟡 Warnings (${warningCount})</button>
          <button class="filter-pill risk-filter-pill" data-risk-filter="fixable">⚡ Quick Fixable (${fixableCount})</button>
        </div>
      </div>
      <div id="risk-cards-container">
      ${risks
        .map((r) => {
          const isFixable = AutoFixEngine.isRuleFixable(r.ruleId);
          const diffPreview = previewFix(r);
          const cat = AiPromptBuilder.getFriendlyCategory(r);
          const shortFile = relPath(r.file);
          return `
        <div class="risk-card ${r.severity.toLowerCase()}" data-severity="${r.severity}" data-fixable="${isFixable ? 'true' : 'false'}" data-search="${escapeHtml((r.title + ' ' + shortFile + ' ' + r.ruleId + ' ' + r.description).toLowerCase())}">
          <div class="risk-header">
            <div class="risk-title-wrap">
              <span class="severity-tag ${r.severity.toLowerCase()}">${r.severity}</span>
              <span class="cat-tag ${cat.badgeClass}">${escapeHtml(cat.label)}</span>
              <span class="risk-title">${escapeHtml(r.title)}</span>
              <span class="rule-code">${escapeHtml(r.ruleId)}</span>
            </div>
            <div class="risk-actions">
              <button class="btn btn-ai btn-sm copy-issue-prompt-btn" data-id="${escapeHtml(r.id)}">
                ✨ Fix with AI
              </button>
              ${
                isFixable
                  ? `<button class="btn btn-heal btn-sm quick-fix-btn" data-id="${escapeHtml(r.id)}" data-file="${escapeHtml(r.file)}" data-line="${r.line}" data-rule="${escapeHtml(r.ruleId)}">
                      ⚡ Quick Fix
                    </button>`
                  : ''
              }
              <button class="btn btn-secondary btn-sm open-evidence-btn" data-file="${escapeHtml(r.file)}" data-line="${r.line}">
                ${escapeHtml(path.basename(r.file))}:${r.line}
              </button>
              ${
                r.ruleId !== 'PC-TSC-001'
                  ? `<button class="btn btn-ghost btn-sm ignore-rule-btn" data-rule="${escapeHtml(r.ruleId)}" title="Disable ${escapeHtml(r.ruleId)} in .proofcode/config.json">🔕 Ignore</button>`
                  : ''
              }
            </div>
          </div>

          <p class="risk-desc">${escapeHtml(r.description)}</p>

          ${
            diffPreview
              ? `<div class="fix-diff">
                   <div class="fix-diff-title">⚡ Auto-Fix Preview</div>
                   <code class="diff-del">- ${escapeHtml(diffPreview.before)}</code>
                   <code class="diff-add">+ ${escapeHtml(diffPreview.after)}</code>
                 </div>`
              : r.snippet
              ? `<pre class="code-preview"><code>${escapeHtml(r.snippet)}</code></pre>`
              : ''
          }

          ${
            r.evidenceTrace.length > 0
              ? `<div class="evidence-path">${r.evidenceTrace
                  .map((t, idx) => `Step ${idx + 1} · Line ${t.line}: ${escapeHtml(t.description)}`)
                  .join('\n')}</div>`
              : ''
          }

          <div class="recommendation-box">
            <strong>Fix:</strong> ${escapeHtml(r.recommendation)}
          </div>
        </div>
      `;
        })
        .join('')}
      </div>`
    }
  </section>

  <section class="tab-pane" id="tab-breakage">
    ${
      breakage.length === 0
        ? `<div class="card empty-state">
             <h3>✅ No Regression Breakage Detected</h3>
             <p>No high-risk modified services with untested callers or signature breaks found.</p>
           </div>`
        : breakage
            .map(
              (b) => `
        <div class="risk-card ${b.severity.toLowerCase()}">
          <div class="risk-header">
            <div class="risk-title-wrap">
              <span class="severity-tag ${b.severity.toLowerCase()}">${b.severity}</span>
              <span class="cat-tag breaking">Regression Risk</span>
              <span class="risk-title">${escapeHtml(b.area)}: ${escapeHtml(b.trigger)}</span>
            </div>
            <div class="risk-actions">
              <button class="btn btn-ai btn-sm copy-breakage-prompt-btn" data-id="${escapeHtml(b.id)}">
                ✨ Fix with AI
              </button>
              ${
                b.evidenceFile
                  ? `<button class="btn btn-secondary btn-sm open-evidence-btn" data-file="${escapeHtml(b.evidenceFile)}" data-line="${b.evidenceLine || 1}">
                      ${escapeHtml(path.basename(b.evidenceFile))}:${b.evidenceLine || 1}
                    </button>`
                  : ''
              }
            </div>
          </div>
          <p class="risk-desc"><strong>Impact:</strong> ${escapeHtml(b.detail)}</p>
          ${
            b.affectedCallersOrRoutes.length > 0
              ? `<div style="margin-top: 8px; font-size: 12px; color: var(--text-muted);">
                   <strong>Dependents at risk:</strong> ${b.affectedCallersOrRoutes
                     .map(
                       (c) =>
                         `<code style="background: rgba(255,255,255,0.06); padding: 2px 6px; border-radius: 4px; margin-right: 4px; color: #93C5FD;">${escapeHtml(c)}</code>`
                     )
                     .join(' ')}
                 </div>`
              : ''
          }
        </div>
      `
            )
            .join('')
    }
  </section>

  <section class="tab-pane" id="tab-impact">
    ${
      !impact || impact.changedSymbols.length === 0
        ? `<div class="card empty-state"><h3>⚡ No exported functions or classes modified in current scope.</h3></div>`
        : `
      <div class="impact-toolbar">
        <div class="impact-search-box">
          <input type="text" id="impact-search" class="impact-search-input" placeholder="🔍 Search functions, callers, files..." />
        </div>
        <div class="impact-filter-pills">
          <button class="filter-pill impact-filter-pill active" data-filter="all">All Symbols (${impact.changedSymbols.length})</button>
          <button class="filter-pill danger impact-filter-pill" data-filter="untested">⚠️ Untested Callers (${impact.untestedCallersCount})</button>
          <button class="filter-pill impact-filter-pill" data-filter="routes">🌐 API Routes (${impact.affectedRoutes.length})</button>
          ${
            impact.untestedCallersCount > 0
              ? `<button id="btn-copy-test-prompt" class="btn btn-ai btn-sm">✨ Write Missing Tests (AI)</button>`
              : ''
          }
        </div>
      </div>

      <div id="impact-symbols-container">
        ${impact.changedSymbols
          .map((sym) => {
            const untestedCallers = sym.callers.filter((c) => !c.hasTest);
            return `
          <div class="blast-symbol-card" data-symbol="${escapeHtml(sym.symbolName.toLowerCase())}" data-file="${escapeHtml(path.basename(sym.filePath).toLowerCase())}" data-untested="${untestedCallers.length}">
            <div class="blast-header">
              <div class="blast-symbol-info">
                <div class="symbol-glyph">ƒ</div>
                <div>
                  <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                    <span class="symbol-name-text">${escapeHtml(sym.symbolName)}</span>
                    <span class="symbol-kind-tag">${escapeHtml(sym.kind)}</span>
                    ${sym.isApiRoute ? '<span class="tag-tested" style="font-size: 9px;">API ROUTE</span>' : ''}
                  </div>
                  <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">
                    in <code>${escapeHtml(relPath(sym.filePath))}</code>
                  </div>
                </div>
              </div>
              <div class="blast-metrics">
                <span class="metric-chip">${sym.callers.length} Callers</span>
                <span class="metric-chip ${untestedCallers.length > 0 ? 'warn' : ''}">${untestedCallers.length} Untested</span>
                <button class="btn btn-secondary btn-sm open-evidence-btn" data-file="${escapeHtml(sym.filePath)}" data-line="1">
                  View Definition
                </button>
              </div>
            </div>

            ${
              sym.callers.length === 0
                ? `<div style="padding: 4px 8px; color: var(--text-muted); font-size: 11.5px;">
                     No downstream callers detected in repository (top-level entrypoint or leaf utility).
                   </div>`
                : `
                <div class="blast-tree-container">
                  ${sym.callers
                    .map(
                      (c) => `
                    <div class="blast-caller-node ${c.hasTest ? 'tested' : 'untested'}" data-caller="${escapeHtml(c.callerName.toLowerCase())}" data-tested="${c.hasTest ? 'true' : 'false'}">
                      <div class="caller-details">
                        <span style="color: var(--text-muted);">↳</span>
                        <span class="caller-name">${escapeHtml(c.callerName)}</span>
                        <span class="caller-file">${escapeHtml(path.basename(c.filePath))}:${c.line}</span>
                        ${
                          c.hasTest
                            ? `<span class="tag-tested">✓ Test Covered</span>`
                            : `<span class="tag-untested">⚠️ Untested Caller</span>`
                        }
                      </div>
                      <button class="btn btn-secondary btn-sm open-evidence-btn" data-file="${escapeHtml(c.filePath)}" data-line="${c.line}">
                        Open Caller
                      </button>
                    </div>
                  `
                    )
                    .join('')}
                </div>
              `
            }
          </div>
        `;
          })
          .join('')}
      </div>

      ${
        impact.affectedRoutes.length > 0
          ? `
        <div class="routes-section-card">
          <div style="font-weight: 700; font-size: 13px; margin-bottom: 8px;">
            🌐 Directly Affected API Endpoints (${impact.affectedRoutes.length})
          </div>
          ${impact.affectedRoutes
            .map(
              (r) => `
            <div class="route-item-row">
              <div>
                <span class="route-badge">${escapeHtml(r.method)}</span>
                <strong style="font-family: var(--mono); font-size: 12px;">${escapeHtml(r.routePath)}</strong>
                <span style="color: var(--text-muted); font-size: 11px; margin-left: 8px;">(${escapeHtml(path.basename(r.filePath))}:${r.line})</span>
              </div>
              <button class="btn btn-secondary btn-sm open-evidence-btn" data-file="${escapeHtml(r.filePath)}" data-line="${r.line}">
                Open Route
              </button>
            </div>
          `
            )
            .join('')}
        </div>
      `
          : ''
      }
    `
    }
  </section>

  <section class="tab-pane" id="tab-checks">
    ${
      checkItems.length === 0
        ? `<div class="card empty-state">
             <h3>Live Compiler &amp; Test Checks Have Not Run Yet</h3>
             <p>Run real TypeScript compilation, ESLint, unit tests, and build verification now.</p>
             <div class="empty-actions">
               <button class="btn btn-primary trigger-live-tests-btn">🧪 Run All Live Checks</button>
             </div>
           </div>`
        : `
      <div style="display: flex; justify-content: flex-end; gap: 8px; margin-bottom: 12px;">
        <button class="btn btn-secondary btn-sm trigger-live-tests-btn">🧪 Re-Run All Live Checks</button>
      </div>
      <div class="checks-grid">
        ${checkItems
          .map(({ data, label }) => {
            const badgeClass =
              data.status === 'PASS' ? 'low' : data.status === 'SKIPPED' ? 'medium' : 'high';
            return `
          <div class="check-card">
            <div class="check-card-head">
              <div>
                <strong>${escapeHtml(label)}</strong>
                ${data.durationMs ? `<span style="opacity: 0.6; font-size: 11px; margin-left: 6px;">(${data.durationMs}ms)</span>` : ''}
              </div>
              <span class="severity-tag ${badgeClass}">${escapeHtml(data.status)}</span>
            </div>
            <div style="font-size: 12px; color: var(--text-secondary);">
              ${escapeHtml(data.message || '')}
            </div>
            ${
              data.status === 'SKIPPED'
                ? `<div style="margin-top: 10px;">
                     <button class="btn btn-secondary btn-sm trigger-live-tests-btn">▶ Run Live Checks Now</button>
                   </div>`
                : ''
            }
            ${
              data.status === 'FAIL'
                ? `<div style="margin-top: 10px;">
                     <button class="btn btn-ai btn-sm copy-all-ai-from-check">✨ Copy AI Fix Prompt</button>
                   </div>`
                : ''
            }
            ${
              data.details
                ? `<details style="margin-top: 8px;" ${data.status === 'FAIL' ? 'open' : ''}>
                     <summary style="cursor: pointer; color: var(--accent); font-size: 11.5px; font-weight: 600;">View Output</summary>
                     <pre class="check-pre" style="color: ${data.status === 'PASS' ? '#7EE787' : '#FCA5A5'};">${escapeHtml(data.details)}</pre>
                   </details>`
                : ''
            }
          </div>
        `;
          })
          .join('')}
      </div>
    `
    }
  </section>

  <section class="tab-pane" id="tab-rules">
    <div class="card">
      <table class="rules-table">
        <thead>
          <tr>
            <th>Status</th>
            <th>Project Rule</th>
            <th>Evidence / Details</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          ${
            rules.length === 0
              ? '<tr><td colspan="4" style="text-align: center; color: var(--text-muted); padding: 24px;">No rules defined. Click "Rules" to customize <code>.proofcode/rules.md</code>.</td></tr>'
              : rules
                  .map(
                    (r) => `
            <tr>
              <td>
                <span class="severity-tag ${r.status === 'PASS' ? 'low' : r.status === 'VIOLATION' ? 'high' : 'medium'}">
                  ${escapeHtml(r.status)}
                </span>
              </td>
              <td>
                <strong>${escapeHtml(r.rule.title)}</strong>
                <div style="font-size: 11px; color: var(--text-muted);">${escapeHtml(r.rule.description)}</div>
              </td>
              <td style="color: ${r.status === 'VIOLATION' ? 'var(--danger)' : 'var(--text-secondary)'};">
                ${escapeHtml(r.detectedMessage || 'Compliant with policy.')}
              </td>
              <td>
                ${
                  r.file && r.line
                    ? `<button class="btn btn-secondary btn-sm open-evidence-btn" data-file="${escapeHtml(r.file)}" data-line="${r.line}">View Code</button>`
                    : '<span style="color: var(--text-muted);">—</span>'
                }
              </td>
            </tr>
          `
                  )
                  .join('')
          }
        </tbody>
      </table>
    </div>
  </section>

  <script>
    const vscode = acquireVsCodeApi();

    document.querySelectorAll('.tab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
        tab.classList.add('active');
        const targetId = tab.getAttribute('data-tab');
        const targetPane = document.getElementById(targetId);
        if (targetPane) targetPane.classList.add('active');
      });
    });

    document.getElementById('btn-verify')?.addEventListener('click', () => vscode.postMessage({ type: 'verify' }));
    document.getElementById('btn-verify-project')?.addEventListener('click', () => vscode.postMessage({ type: 'verifyProject' }));
    document.getElementById('btn-verify-file')?.addEventListener('click', () => vscode.postMessage({ type: 'verifyFile' }));
    document.getElementById('btn-export')?.addEventListener('click', () => vscode.postMessage({ type: 'exportMarkdown' }));
    document.getElementById('btn-init-rules')?.addEventListener('click', () => vscode.postMessage({ type: 'initRules' }));
    document.getElementById('btn-copy-test-prompt')?.addEventListener('click', () => vscode.postMessage({ type: 'copyTestPrompt' }));

    document.querySelectorAll('.empty-audit-file').forEach(btn => {
      btn.addEventListener('click', () => vscode.postMessage({ type: 'verifyFile' }));
    });
    document.querySelectorAll('.empty-audit-project').forEach(btn => {
      btn.addEventListener('click', () => vscode.postMessage({ type: 'verifyProject' }));
    });

    document.querySelectorAll('.trigger-live-tests-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        btn.innerText = '⏳ Running...';
        btn.style.opacity = '0.7';
        vscode.postMessage({ type: 'verifyWithTests' });
      });
    });

    document.getElementById('btn-run-tests')?.addEventListener('click', () => {
      const btn = document.getElementById('btn-run-tests');
      if (btn) { btn.innerText = '⏳ Running...'; btn.style.opacity = '0.7'; }
      vscode.postMessage({ type: 'verifyWithTests' });
    });

    const flashButton = (btn, label) => {
      const orig = btn.innerText;
      btn.innerText = label;
      setTimeout(() => { btn.innerText = orig; }, 1800);
    };

    document.getElementById('btn-copy-pr')?.addEventListener('click', (e) => {
      flashButton(e.currentTarget, '✅ Copied!');
      vscode.postMessage({ type: 'copyPrSummary' });
    });

    document.getElementById('btn-copy-ai')?.addEventListener('click', (e) => {
      flashButton(e.currentTarget, '✅ Prompt Copied!');
      vscode.postMessage({ type: 'copyAiPrompt' });
    });

    document.querySelectorAll('.copy-all-ai-from-check').forEach(btn => {
      btn.addEventListener('click', (e) => {
        flashButton(e.currentTarget, '✅ Prompt Copied!');
        vscode.postMessage({ type: 'copyAiPrompt' });
      });
    });

    document.getElementById('btn-autofix')?.addEventListener('click', () => {
      const btn = document.getElementById('btn-autofix');
      if (btn) { btn.innerText = '⏳ Auto-Fixing...'; btn.style.opacity = '0.7'; }
      vscode.postMessage({ type: 'autoFixAll' });
    });

    document.querySelectorAll('.copy-issue-prompt-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        flashButton(btn, '✅ Copied!');
        vscode.postMessage({ type: 'copyIssuePrompt', id: btn.getAttribute('data-id') });
      });
    });

    document.querySelectorAll('.copy-breakage-prompt-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        flashButton(btn, '✅ Copied!');
        vscode.postMessage({ type: 'copyBreakagePrompt', id: btn.getAttribute('data-id') });
      });
    });

    document.querySelectorAll('.quick-fix-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const file = btn.getAttribute('data-file');
        const line = parseInt(btn.getAttribute('data-line') || '1', 10);
        const ruleId = btn.getAttribute('data-rule') || '';
        const id = btn.getAttribute('data-id') || '';
        btn.innerText = '⏳ Fixing...';
        btn.style.opacity = '0.7';
        vscode.postMessage({ type: 'applyQuickFix', file, line, ruleId, id });
      });
    });

    document.querySelectorAll('.open-evidence-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const file = btn.getAttribute('data-file');
        const line = parseInt(btn.getAttribute('data-line') || '1', 10);
        vscode.postMessage({ type: 'openEvidence', file, line });
      });
    });

    document.querySelectorAll('.ignore-rule-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const ruleId = btn.getAttribute('data-rule');
        if (ruleId) vscode.postMessage({ type: 'ignoreRule', ruleId });
      });
    });

    const riskSearch = document.getElementById('risk-search');
    let activeRiskFilter = 'all';

    function applyRiskFilters() {
      const q = (riskSearch ? riskSearch.value : '').toLowerCase().trim();
      document.querySelectorAll('#risk-cards-container .risk-card').forEach(card => {
        const sev = card.getAttribute('data-severity') || '';
        const fixable = card.getAttribute('data-fixable') === 'true';
        const hay = card.getAttribute('data-search') || '';
        const matchQuery = !q || hay.includes(q);
        const matchFilter =
          activeRiskFilter === 'all' ||
          (activeRiskFilter === 'fixable' && fixable) ||
          (activeRiskFilter === sev);
        card.style.display = (matchQuery && matchFilter) ? 'block' : 'none';
      });
    }

    riskSearch?.addEventListener('input', applyRiskFilters);
    document.querySelectorAll('.risk-filter-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        document.querySelectorAll('.risk-filter-pill').forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        activeRiskFilter = pill.getAttribute('data-risk-filter') || 'all';
        applyRiskFilters();
      });
    });

    const searchInput = document.getElementById('impact-search');
    let activeFilter = 'all';

    function applyImpactFilters() {
      const query = (searchInput ? searchInput.value : '').toLowerCase().trim();
      const symbolCards = document.querySelectorAll('.blast-symbol-card');

      symbolCards.forEach(card => {
        const symName = card.getAttribute('data-symbol') || '';
        const fileName = card.getAttribute('data-file') || '';
        const untestedCount = parseInt(card.getAttribute('data-untested') || '0', 10);
        const callerNodes = card.querySelectorAll('.blast-caller-node');

        let matchesSearch = !query || symName.includes(query) || fileName.includes(query);
        let visibleCallersCount = 0;

        callerNodes.forEach(node => {
          const callerName = node.getAttribute('data-caller') || '';
          const isTested = node.getAttribute('data-tested') === 'true';
          let callerMatchSearch = !query || callerName.includes(query) || matchesSearch;
          let callerMatchFilter = activeFilter === 'all' || (activeFilter === 'untested' && !isTested);

          if (callerMatchSearch && callerMatchFilter) {
            node.style.display = 'flex';
            visibleCallersCount++;
          } else {
            node.style.display = 'none';
          }
        });

        const showCard = (activeFilter === 'all' && (matchesSearch || visibleCallersCount > 0)) ||
                         (activeFilter === 'untested' && untestedCount > 0 && (matchesSearch || visibleCallersCount > 0));
        card.style.display = showCard ? 'block' : 'none';
      });

      const routesCard = document.querySelector('.routes-section-card');
      if (routesCard) {
        routesCard.style.display = (activeFilter === 'all' || activeFilter === 'routes') ? 'block' : 'none';
      }
    }

    searchInput?.addEventListener('input', applyImpactFilters);
    document.querySelectorAll('.impact-filter-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        document.querySelectorAll('.impact-filter-pill').forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        activeFilter = pill.getAttribute('data-filter') || 'all';
        applyImpactFilters();
      });
    });
  </script>
</body>
</html>`;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
