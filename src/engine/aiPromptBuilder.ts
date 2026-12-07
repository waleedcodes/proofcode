import * as path from 'node:path';
import { BreakageRiskItem, RiskFinding, VerificationReport } from '../types';

export interface FriendlyCategoryInfo {
  label: string;
  badgeClass: 'ai' | 'security' | 'breaking' | 'compiler' | 'reliability';
}

export class AiPromptBuilder {
  /**
   * Maps rule IDs and categories into plain-English labels that make immediate sense to vibe coders.
   */
  public static getFriendlyCategory(risk: RiskFinding): FriendlyCategoryInfo {
    switch (risk.ruleId) {
      case 'PC-TSC-001':
        return { label: 'TypeScript Error', badgeClass: 'compiler' };
      case 'PC-STUB-001':
      case 'PC-STUB-002':
        return { label: 'AI Stub / Incomplete', badgeClass: 'ai' };
      case 'PC-QUAL-001':
        return { label: 'Debug Leftover', badgeClass: 'ai' };
      case 'PC-ENV-001':
      case 'PC-ENV-002':
        return { label: 'Env / Config Bug', badgeClass: 'reliability' };
      case 'PC-IMPORT-001':
        return { label: 'Hallucinated Package', badgeClass: 'ai' };
      case 'PC-IMPORT-002':
        return { label: 'Broken Local Import', badgeClass: 'ai' };
      case 'PC-TYPE-001':
        return { label: 'Type Safety Bypass', badgeClass: 'ai' };
      case 'PC-TEST-001':
        return { label: 'Deleted Assertions', badgeClass: 'ai' };
      case 'PC-BREAK-001':
        return { label: 'Breaking Signature', badgeClass: 'breaking' };
      case 'PC-ACTION-001':
      case 'PC-ACTION-002':
      case 'PC-ACTION-003':
      case 'PC-LEAK-001':
        return { label: 'Next.js Security', badgeClass: 'security' };
      case 'PC-SEC-001':
      case 'PC-SEC-002':
      case 'PC-SEC-003':
      case 'PC-SEC-004':
      case 'PC-SEC-005':
      case 'PC-SEC-007':
      case 'PC-AUTH-001':
      case 'PC-DATA-002':
      case 'PC-SCOPE-001':
        return { label: 'Security', badgeClass: 'security' };
      default:
        return { label: 'Reliability', badgeClass: 'reliability' };
    }
  }

  /**
   * Builds a surgical, paste-ready prompt for Cursor, Antigravity, Claude, or Copilot
   * to fix every verified issue without breaking callers.
   */
  public static buildFullFixPrompt(report: VerificationReport): string {
    const rel = (p: string): string => {
      if (!p) return p;
      return path.isAbsolute(p) && report.repoRoot ? path.relative(report.repoRoot, p) : p;
    };

    const lines: string[] = [];
    lines.push('Fix the verified issues below in my current code changes.');
    lines.push('Constraints:');
    lines.push('- Make minimal, surgical edits without breaking existing callers or exports.');
    lines.push('- Do NOT silence errors with `@ts-ignore`, `@ts-nocheck`, or `as any`.');
    lines.push('- Do NOT wrap unrelated queries in empty `try/catch` blocks or leave TODO placeholders.');
    lines.push('');

    // 1. Live TypeScript / ESLint / Unit Test failures
    const failedChecks = [
      report.checks.typescript,
      report.checks.eslint,
      report.checks.unitTests,
      report.checks.build
    ].filter((c) => c.status === 'FAIL');

    if (failedChecks.length > 0) {
      lines.push('## Failed Compiler / Test Checks');
      for (const chk of failedChecks) {
        lines.push(`### ${chk.name} (${chk.status})`);
        if (chk.message) lines.push(chk.message);
        if (chk.details) {
          lines.push('```text');
          lines.push(chk.details.slice(0, 1500));
          lines.push('```');
        }
        lines.push('');
      }
    }

    // 2. Prioritize High & Medium findings first, then Low if nothing higher exists
    const prioritizedRisks = [...report.risks].sort((a, b) => {
      const rank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
      return rank[a.severity] - rank[b.severity];
    });

    const actionableRisks = prioritizedRisks.filter(
      (r) => r.severity === 'HIGH' || r.severity === 'MEDIUM'
    );
    const chosenRisks =
      actionableRisks.length > 0 ? actionableRisks.slice(0, 15) : prioritizedRisks.slice(0, 10);

    if (chosenRisks.length > 0) {
      lines.push('## Issues to Fix');
      chosenRisks.forEach((risk, idx) => {
        lines.push(
          `${idx + 1}. **[${risk.severity}] ${risk.title}** (\`${rel(risk.file)}:${risk.line}\`)`
        );
        lines.push(`   - Problem: ${risk.description}`);
        lines.push(`   - Required Fix: ${risk.recommendation}`);
        if (risk.snippet) {
          lines.push('   ```ts');
          lines.push(
            risk.snippet
              .split('\n')
              .slice(0, 6)
              .map((l) => `   ${l}`)
              .join('\n')
          );
          lines.push('   ```');
        }
      });
      lines.push('');
    }

    // 3. Rule violations
    const violations = report.rules.filter((r) => r.status === 'VIOLATION');
    if (violations.length > 0) {
      lines.push('## Project Rule Violations');
      for (const v of violations) {
        const loc = v.file ? ` (${rel(v.file)}:${v.line || 1})` : '';
        lines.push(`- **${v.rule.title}**${loc}: ${v.detectedMessage || v.rule.description}`);
      }
      lines.push('');
    }

    // 4. Callers that must stay compatible
    const symbolsWithCallers = report.impact.changedSymbols.filter((s) => s.callers.length > 0);
    if (symbolsWithCallers.length > 0) {
      lines.push('## Downstream Callers That Must Keep Working');
      for (const sym of symbolsWithCallers.slice(0, 8)) {
        const callerList = sym.callers
          .slice(0, 5)
          .map((c) => `${c.callerName} (${rel(c.filePath)}:${c.line})`)
          .join(', ');
        lines.push(`- \`${sym.symbolName}\` is called by: ${callerList}`);
      }
      lines.push('');
    }

    if (chosenRisks.length === 0 && failedChecks.length === 0 && violations.length === 0) {
      return 'All static, compiler, and project checks currently pass with no blocking issues detected.';
    }

    return lines.join('\n');
  }

  /**
   * Builds a focused prompt for a single finding.
   */
  public static buildSingleRiskPrompt(risk: RiskFinding, repoRoot?: string): string {
    const relPath =
      repoRoot && path.isAbsolute(risk.file) ? path.relative(repoRoot, risk.file) : risk.file;

    const lines = [
      `Fix this ${risk.severity} issue in \`${relPath}\` around line ${risk.line}:`,
      '',
      `**Issue:** ${risk.title} (${risk.ruleId})`,
      `**Details:** ${risk.description}`,
      `**How to fix:** ${risk.recommendation}`
    ];

    if (risk.snippet) {
      lines.push('', 'Relevant code:', '```ts', risk.snippet, '```');
    }

    lines.push(
      '',
      'Make a clean, surgical fix while keeping existing function signatures and callers intact.'
    );
    return lines.join('\n');
  }

  /**
   * Builds a focused prompt for a breakage risk warning.
   */
  public static buildBreakagePrompt(item: BreakageRiskItem, repoRoot?: string): string {
    const relPath =
      item.evidenceFile && repoRoot && path.isAbsolute(item.evidenceFile)
        ? path.relative(repoRoot, item.evidenceFile)
        : item.evidenceFile || 'workspace';

    const lines = [
      `Review and safeguard this potential breaking change in \`${relPath}\`:`,
      '',
      `**Area:** ${item.area} (${item.severity})`,
      `**Trigger:** ${item.trigger}`,
      `**Impact:** ${item.detail}`
    ];

    if (item.affectedCallersOrRoutes.length > 0) {
      lines.push(`**Dependents to verify/update:** ${item.affectedCallersOrRoutes.join(', ')}`);
    }

    lines.push('', 'Update any incompatible callers or add defensive validation and unit tests.');
    return lines.join('\n');
  }

  /**
   * Builds a prompt asking AI to generate tests for untested callers.
   */
  public static buildTestPrompt(report: VerificationReport): string {
    const rel = (p: string): string =>
      report.repoRoot && path.isAbsolute(p) ? path.relative(report.repoRoot, p) : p;

    const untested = report.impact.affectedCallers.filter((c) => !c.hasTest);
    if (untested.length === 0) {
      return 'Write unit tests covering edge cases for the currently modified functions.';
    }

    const lines = [
      'Write focused unit tests for these modified code paths and untested callers:',
      ''
    ];
    for (const c of untested.slice(0, 10)) {
      lines.push(`- Caller \`${c.callerName}\` in \`${rel(c.filePath)}:${c.line}\``);
    }
    lines.push(
      '',
      'Test happy paths, null/empty edge cases, and error handling without deleting or weakening existing assertions.'
    );
    return lines.join('\n');
  }
}
