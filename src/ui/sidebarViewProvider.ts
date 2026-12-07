import * as path from 'node:path';
import * as vscode from 'vscode';
import { AutoFixEngine } from '../fixer/autoFixEngine';
import { VerificationReport } from '../types';

export type SidebarScopeMode = 'diff' | 'file' | 'project';

export class ProofCodeSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'proofcode.views.aiGuard';

  private _view?: vscode.WebviewView;
  private _report: VerificationReport | null = null;
  private _scopeMode: SidebarScopeMode = 'diff';
  private _activeFileName?: string;

  constructor(private readonly _extensionUri: vscode.Uri) {}

  public getExtensionUri(): vscode.Uri {
    return this._extensionUri;
  }

  public setReport(
    report: VerificationReport | null,
    scopeMode: SidebarScopeMode = 'diff',
    activeFileName?: string
  ): void {
    this._report = report;
    this._scopeMode = scopeMode;
    this._activeFileName = activeFileName;
    if (this._view) {
      this._view.webview.html = this._getHtml(this._report);
    }
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this._view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri]
    };

    webviewView.webview.html = this._getHtml(this._report);

    webviewView.webview.onDidReceiveMessage(async (msg) => {
      switch (msg.type) {
        case 'verifyDiff':
          await vscode.commands.executeCommand('proofcode.verifyChange');
          break;
        case 'verifyFile':
          await vscode.commands.executeCommand('proofcode.verifyCurrentFile');
          break;
        case 'verifyProject':
          await vscode.commands.executeCommand('proofcode.verifyProject');
          break;
        case 'verifyWithTests':
          await vscode.commands.executeCommand('proofcode.verifyWithLiveTests');
          break;
        case 'copyAiPrompt':
          await vscode.commands.executeCommand('proofcode.copyAiFixPrompt');
          break;
        case 'autoFixAll':
          await vscode.commands.executeCommand('proofcode.fixAll');
          break;
        case 'openDashboard':
          await vscode.commands.executeCommand('proofcode.openDashboard');
          break;
        case 'openEvidence':
          if (msg.file && msg.line) {
            await vscode.commands.executeCommand('proofcode.openEvidence', msg.file, msg.line);
          }
          break;
        case 'copySinglePrompt':
          if (msg.id) {
            await vscode.commands.executeCommand('proofcode.copySingleIssuePrompt', msg.id);
          }
          break;
        case 'fixSingleIssue':
          if (msg.file && msg.line && msg.ruleId) {
            await vscode.commands.executeCommand(
              'proofcode.fixSingleIssue',
              msg.file,
              msg.line,
              msg.ruleId,
              msg.id
            );
          }
          break;
      }
    });
  }

  private _getHtml(report: VerificationReport | null): string {
    const score = report?.score.total ?? 0;
    const verdict = report?.verdict ?? 'NEEDS_REVIEW';
    const filesChanged = report?.summary.filesChanged ?? 0;
    const highCount = report?.summary.highRiskCount ?? 0;
    const medCount = report?.summary.mediumRiskCount ?? 0;
    const totalIssues = report?.risks.length ?? 0;
    const untestedCallers = report?.impact.untestedCallersCount ?? 0;
    const fixableCount = report
      ? report.risks.filter((r) => AutoFixEngine.isRuleFixable(r.ruleId)).length
      : 0;
    const tsFailed = report?.checks.typescript.status === 'FAIL';
    const testsFailed = report?.checks.unitTests.status === 'FAIL';

    const hasActionableWork = totalIssues > 0 || tsFailed || testsFailed;
    const isEmptyCleanDiff = Boolean(
      report && filesChanged === 0 && totalIssues === 0 && !tsFailed && !testsFailed
    );

    let verdictLabel = 'Awaiting Scan';
    let verdictColor = '#94A3B8';
    let statusMessage = 'Run a verification scan on your AI changes or current file.';

    if (report) {
      if (isEmptyCleanDiff) {
        verdictLabel = 'CLEAN WORKSPACE';
        verdictColor = '#38BDF8';
        statusMessage = 'No uncommitted diff yet. Audit active file or full project.';
      } else if (verdict === 'READY_TO_SHIP') {
        verdictLabel = 'READY TO SHIP';
        verdictColor = '#10B981';
        statusMessage = `${filesChanged} file(s) clean with 0 blocking issues.`;
      } else if (verdict === 'NEEDS_REVIEW') {
        verdictLabel = 'NEEDS REVIEW';
        verdictColor = '#F59E0B';
        statusMessage = `${totalIssues} finding(s) across ${filesChanged} file(s).`;
      } else {
        verdictLabel = 'BLOCKED';
        verdictColor = '#EF4444';
        statusMessage = `${highCount} blocker(s)${tsFailed ? ' + TS errors' : ''} found.`;
      }
    }

    const scopeLabel =
      this._scopeMode === 'project'
        ? 'Full Project'
        : this._scopeMode === 'file'
        ? `File: ${this._activeFileName || 'Active'}`
        : 'Git Diff';

    const prioritizedIssues = report
      ? [...report.risks]
          .sort((a, b) => {
            const rank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
            return rank[a.severity] - rank[b.severity];
          })
          .slice(0, 5)
      : [];

    const circumference = 213.6;
    const dashOffset = report ? circumference - (circumference * score) / 100 : circumference;

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:var(--vscode-font-family,-apple-system,sans-serif);color:var(--vscode-foreground);padding:11px;font-size:12px;line-height:1.4}
.card{background:var(--vscode-editorWidget-background,rgba(255,255,255,0.04));border:1px solid var(--vscode-panel-border,rgba(255,255,255,0.1));border-radius:10px;padding:11px;margin-bottom:9px}
.top-chips{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:9px}
.chip{display:inline-flex;align-items:center;gap:5px;font-size:10px;font-weight:600;color:var(--vscode-descriptionForeground);background:rgba(128,128,128,0.12);padding:2px 8px;border-radius:999px}
.live-dot{width:6px;height:6px;border-radius:50%;background:#10B981;box-shadow:0 0 6px #10B981}
.hero-row{display:flex;align-items:center;gap:11px;margin-bottom:9px}
.ring-wrap{position:relative;width:64px;height:64px;flex-shrink:0}
.ring-svg{width:64px;height:64px;transform:rotate(-90deg)}
.ring-bg{fill:none;stroke:rgba(128,128,128,0.2);stroke-width:6}
.ring-fg{fill:none;stroke:${verdictColor};stroke-width:6;stroke-linecap:round;stroke-dasharray:${circumference};stroke-dashoffset:${dashOffset};transition:stroke-dashoffset .4s ease}
.ring-score{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:800;font-variant-numeric:tabular-nums}
.verdict-pill{display:inline-block;font-size:10px;font-weight:700;letter-spacing:.5px;padding:2px 7px;border-radius:999px;color:${verdictColor};background:${verdictColor}22;border:1px solid ${verdictColor}55;margin-bottom:4px}
.status-desc{font-size:11px;color:var(--vscode-descriptionForeground)}
.stats-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:6px}
.stat{background:rgba(128,128,128,0.08);border-radius:6px;padding:5px 8px}
.stat-label{font-size:10px;color:var(--vscode-descriptionForeground)}
.stat-val{font-size:13px;font-weight:700;font-variant-numeric:tabular-nums}
.actions{display:flex;flex-direction:column;gap:6px}
.btn-row{display:grid;grid-template-columns:1fr 1fr;gap:6px}
button{display:inline-flex;align-items:center;justify-content:center;gap:5px;width:100%;padding:7px 9px;border-radius:7px;border:1px solid transparent;font-size:11.5px;font-weight:600;cursor:pointer;font-family:inherit;transition:opacity .12s}
button:hover{opacity:.9}
.btn-ai{background:linear-gradient(135deg,#00E599 0%,#0EA5E9 100%);color:#030712;font-weight:700}
.btn-fix{background:linear-gradient(135deg,#8B5CF6 0%,#6366F1 100%);color:#FFF}
.btn-primary{background:var(--vscode-button-background,#007ACC);color:var(--vscode-button-foreground,#FFF)}
.btn-secondary{background:var(--vscode-button-secondaryBackground,rgba(128,128,128,0.16));color:var(--vscode-button-secondaryForeground,var(--vscode-foreground));border-color:var(--vscode-panel-border,rgba(255,255,255,0.1))}
.section-title{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.6px;color:var(--vscode-descriptionForeground);margin:10px 0 6px;display:flex;justify-content:space-between}
.issue-item{background:rgba(128,128,128,0.06);border:1px solid var(--vscode-panel-border,rgba(255,255,255,0.08));border-radius:7px;padding:7px 8px;margin-bottom:6px}
.issue-item.high{border-left:3px solid #EF4444}
.issue-item.medium{border-left:3px solid #F59E0B}
.issue-item.low{border-left:3px solid #38BDF8}
.issue-top{display:flex;justify-content:space-between;align-items:flex-start;gap:6px;margin-bottom:4px}
.issue-title{font-size:11.5px;font-weight:600;word-break:break-word}
.issue-meta{display:flex;justify-content:space-between;align-items:center;gap:6px}
.issue-loc{font-size:10.5px;color:var(--vscode-textLink-foreground,#38BDF8);cursor:pointer;text-decoration:underline;background:none;border:none;padding:0;width:auto;justify-content:flex-start}
.mini-actions{display:flex;gap:4px}
.mini-btn{width:auto;padding:2px 6px;font-size:10.5px;border-radius:5px;border:1px solid var(--vscode-panel-border,rgba(255,255,255,0.12));background:rgba(128,128,128,0.16);color:var(--vscode-foreground)}
.mini-btn.ai{background:rgba(0,229,153,0.18);color:#00E599;border-color:rgba(0,229,153,0.35)}
.mini-btn.fix{background:rgba(139,92,246,0.2);color:#C4B5FD;border-color:rgba(139,92,246,0.35)}
</style>
</head>
<body>
  <div class="card">
    <div class="top-chips">
      <span class="chip">🛡️ ${escapeHtml(scopeLabel)}</span>
      <span class="chip"><span class="live-dot"></span>Live Guard</span>
    </div>
    <div class="hero-row">
      <div class="ring-wrap">
        <svg class="ring-svg" viewBox="0 0 76 76">
          <circle class="ring-bg" cx="38" cy="38" r="34"></circle>
          <circle class="ring-fg" cx="38" cy="38" r="34"></circle>
        </svg>
        <div class="ring-score">${report ? (isEmptyCleanDiff ? '—' : `${score}%`) : '—'}</div>
      </div>
      <div>
        <div class="verdict-pill">${verdictLabel}</div>
        <div class="status-desc">${escapeHtml(statusMessage)}</div>
      </div>
    </div>
    <div class="stats-grid">
      <div class="stat">
        <div class="stat-label">High / Med</div>
        <div class="stat-val" style="color:${highCount > 0 ? '#EF4444' : medCount > 0 ? '#F59E0B' : '#10B981'}">${highCount} / ${medCount}</div>
      </div>
      <div class="stat">
        <div class="stat-label">TS / Tests</div>
        <div class="stat-val" style="color:${tsFailed || testsFailed ? '#EF4444' : 'inherit'}">${report ? `${report.checks.typescript.status} / ${report.checks.unitTests.status}` : 'IDLE'}</div>
      </div>
      <div class="stat">
        <div class="stat-label">Files Scanned</div>
        <div class="stat-val">${filesChanged}</div>
      </div>
      <div class="stat">
        <div class="stat-label">Untested Callers</div>
        <div class="stat-val" style="color:${untestedCallers > 0 ? '#F59E0B' : 'inherit'}">${untestedCallers}</div>
      </div>
    </div>
  </div>

  ${
    hasActionableWork
      ? `<div class="actions" style="margin-bottom:9px">
           <button class="btn-ai" id="btn-copy-ai">✨ Copy AI Fix Prompt</button>
           ${fixableCount > 0 ? `<button class="btn-fix" id="btn-auto-fix">🛠️ Auto-Fix Safe Issues (${fixableCount})</button>` : ''}
         </div>`
      : ''
  }

  ${
    prioritizedIssues.length > 0
      ? `<div class="section-title"><span>Top Issues (${totalIssues})</span><span>Click to jump</span></div>
         ${prioritizedIssues
           .map((r) => {
             const fixable = AutoFixEngine.isRuleFixable(r.ruleId);
             return `<div class="issue-item ${r.severity.toLowerCase()}">
               <div class="issue-top">
                 <div class="issue-title">${escapeHtml(r.title)}</div>
               </div>
               <div class="issue-meta">
                 <button class="issue-loc open-ev-btn" data-file="${escapeHtml(r.file)}" data-line="${r.line}">${escapeHtml(path.basename(r.file))}:${r.line}</button>
                 <div class="mini-actions">
                   <button class="mini-btn ai copy-one-ai" data-id="${escapeHtml(r.id)}" title="Copy AI Fix Prompt">✨ AI</button>
                   ${fixable ? `<button class="mini-btn fix fix-one-btn" data-id="${escapeHtml(r.id)}" data-file="${escapeHtml(r.file)}" data-line="${r.line}" data-rule="${escapeHtml(r.ruleId)}" title="Apply Auto-Fix">⚡ Fix</button>` : ''}
                 </div>
               </div>
             </div>`;
           })
           .join('')}`
      : ''
  }

  <div class="section-title"><span>Scan Scope</span></div>
  <div class="actions">
    <div class="btn-row">
      <button class="btn-primary" id="btn-verify-diff">⚡ Verify Diff</button>
      <button class="btn-secondary" id="btn-verify-file">🔍 Active File</button>
    </div>
    <div class="btn-row">
      <button class="btn-secondary" id="btn-verify-project">🚀 Full Project</button>
      <button class="btn-secondary" id="btn-run-tests">🧪 Live Tests</button>
    </div>
    <button class="btn-secondary" id="btn-open-studio" style="margin-top:2px">📊 Open Full Studio</button>
  </div>

  <script>
    const vscode = acquireVsCodeApi();
    const bind = (id, type) => document.getElementById(id)?.addEventListener('click', () => vscode.postMessage({ type }));
    bind('btn-copy-ai', 'copyAiPrompt');
    bind('btn-auto-fix', 'autoFixAll');
    bind('btn-verify-diff', 'verifyDiff');
    bind('btn-verify-file', 'verifyFile');
    bind('btn-verify-project', 'verifyProject');
    bind('btn-run-tests', 'verifyWithTests');
    bind('btn-open-studio', 'openDashboard');
    document.querySelectorAll('.open-ev-btn').forEach(b => b.addEventListener('click', () => {
      vscode.postMessage({ type: 'openEvidence', file: b.getAttribute('data-file'), line: parseInt(b.getAttribute('data-line') || '1', 10) });
    }));
    document.querySelectorAll('.copy-one-ai').forEach(b => b.addEventListener('click', () => {
      vscode.postMessage({ type: 'copySinglePrompt', id: b.getAttribute('data-id') });
    }));
    document.querySelectorAll('.fix-one-btn').forEach(b => b.addEventListener('click', () => {
      vscode.postMessage({ type: 'fixSingleIssue', id: b.getAttribute('data-id'), file: b.getAttribute('data-file'), line: parseInt(b.getAttribute('data-line') || '1', 10), ruleId: b.getAttribute('data-rule') });
    }));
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
