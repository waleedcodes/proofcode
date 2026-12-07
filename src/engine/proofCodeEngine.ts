import * as fs from 'node:fs';
import * as path from 'node:path';
import { GitService } from '../git/gitService';
import { ProjectGraph } from '../graph/projectGraph';
import { ProjectRulesEngine } from '../rules/projectRulesEngine';
import { RiskEngine } from '../rules/riskEngine';
import { ContractAnalyzer } from '../analyzer/contractAnalyzer';
import { TestRunner } from '../test-runner/testRunner';
import { ProofCodeConfigLoader } from '../config/proofCodeConfig';
import { AutoFixEngine, AutoFixEngineOptions, AutoFixSummary } from '../fixer/autoFixEngine';
import {
  BreakageRiskItem,
  CheckResult,
  FileDiff,
  ImpactAnalysis,
  RiskFinding,
  RuleResult,
  VerificationReport,
  VerificationScore,
  VerificationVerdict
} from '../types';

export interface VerifyOptions {
  staged?: boolean;
  baseRef?: string;
  runLiveTests?: boolean;
  rulesFilePath?: string;
  allFiles?: boolean;
  targetFiles?: string[];
  editorChecks?: {
    typescript?: CheckResult;
    eslint?: CheckResult;
  };
  editorRisks?: RiskFinding[];
}

export class ProofCodeEngine {
  private workspaceRoot: string;
  private gitService: GitService;
  private testRunner: TestRunner;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
    this.gitService = new GitService({ cwd: workspaceRoot });
    this.testRunner = new TestRunner();
  }

  public getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  public async verify(options: VerifyOptions = {}): Promise<VerificationReport> {
    const repoRoot = await this.gitService.getRepoRoot();
    const branch = await this.gitService.getCurrentBranch(repoRoot);

    // 1. Git Diff & Change Extraction
    const diffResult = await this.gitService.getDiff({
      staged: options.staged,
      baseRef: options.baseRef,
      repoRoot
    });

    // If workspaceRoot is a subfolder of repoRoot, scope verification to workspaceRoot
    const targetWorkspace = path.resolve(this.workspaceRoot);
    const isSubfolder =
      targetWorkspace !== path.resolve(repoRoot) &&
      targetWorkspace.startsWith(path.resolve(repoRoot));

    let filesToVerify = isSubfolder
      ? diffResult.files.filter((f) => {
          const full = path.resolve(repoRoot, f.newPath);
          return full.startsWith(targetWorkspace);
        })
      : diffResult.files;

    const activeRoot = isSubfolder ? targetWorkspace : repoRoot;

    // Support auditing specific target files (e.g. active file audit), subfolder workspaces, or full-project audits
    if (options.targetFiles && options.targetFiles.length > 0) {
      filesToVerify = options.targetFiles
        .filter((fp) => fs.existsSync(fp) && fs.statSync(fp).isFile())
        .map((fp: string) => {
          const content = fs.readFileSync(fp, 'utf8');
          const lineCount = content.split('\n').length;
          const lines: number[] = [];
          for (let i = 1; i <= lineCount; i++) lines.push(i);
          return {
            oldPath: path.relative(repoRoot, fp),
            newPath: path.relative(repoRoot, fp),
            isNew: false,
            isDeleted: false,
            isRenamed: false,
            status: 'modified' as const,
            addedLines: lines,
            deletedLines: [],
            hunks: [],
            modifiedLineRanges: [{ start: 1, end: lineCount }]
          };
        });
    } else if ((filesToVerify.length === 0 && isSubfolder) || options.allFiles) {
      const graphHelper = new ProjectGraph(activeRoot);
      const allFiles = graphHelper.findSourceFiles(activeRoot);
      filesToVerify = allFiles.map((fp: string) => {
        const content = fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : '';
        const lineCount = content.split('\n').length;
        const lines: number[] = [];
        for (let i = 1; i <= lineCount; i++) lines.push(i);
        return {
          oldPath: path.relative(repoRoot, fp),
          newPath: path.relative(repoRoot, fp),
          isNew: false,
          isDeleted: false,
          isRenamed: false,
          status: 'modified' as const,
          addedLines: lines,
          deletedLines: [],
          hunks: [],
          modifiedLineRanges: [{ start: 1, end: lineCount }]
        };
      });
    }

    // 2. Load project configuration (.proofcode/config.json, proofcode.config.json, or package.json)
    const config = ProofCodeConfigLoader.loadConfig(activeRoot);

    // Filter out files matching config.ignore patterns
    if (config.ignore && config.ignore.length > 0) {
      filesToVerify = filesToVerify.filter((f) => {
        const norm = f.newPath.replace(/\\/g, '/');
        const isIgnored = config.ignore.some((pattern) => {
          const clean = pattern.replace(/^\*\*\//, '').replace(/\/\*\*$/, '');
          return norm.includes(clean);
        });
        return !isIgnored;
      });
    }

    // 3. Project Graph & Dependency Mapping
    const graph = new ProjectGraph(activeRoot);
    await graph.buildGraph();

    // Map changed files to added/changed lines
    const fileChangedLines = new Map<string, number[]>();
    for (const file of filesToVerify) {
      const fullPath = path.resolve(repoRoot, file.newPath);
      fileChangedLines.set(fullPath, file.addedLines);
    }

    // 3. Compute Change Impact
    const impact = graph.computeImpact(fileChangedLines);

    // 4. Static Risk Analysis on changed files
    const allRisks: RiskFinding[] = [];
    for (const file of filesToVerify) {
      const fullPath = path.resolve(repoRoot, file.newPath);
      const risks = RiskEngine.analyzeFile(fullPath, undefined, file);
      allRisks.push(...risks);
    }

    // 4b. Breaking Contract & Signature Drift Analysis (PC-BREAK-001)
    const contractBreaks = await ContractAnalyzer.analyzeContractBreaks(
      repoRoot,
      filesToVerify,
      graph,
      this.gitService
    );
    allRisks.push(...contractBreaks);

    // 4c. Live Editor Compiler / Linter Risks (when invoked inside VS Code / IDE)
    if (options.editorRisks && options.editorRisks.length > 0) {
      allRisks.push(...options.editorRisks);
    }

    // Apply rule configuration overrides (e.g. disable a rule with "off" or elevate severity)
    const effectiveRisks = ProofCodeConfigLoader.applyRuleOverrides(allRisks, config);

    // 5. Project Rules Verification
    const rulesEngine = new ProjectRulesEngine(activeRoot, options.rulesFilePath);
    const ruleResults = await rulesEngine.evaluateRules(filesToVerify, graph);

    // 6. Test Runner Checks (never report fake PASS when checks did not actually run)
    let tsCheck: CheckResult = options.editorChecks?.typescript ?? {
      name: 'TypeScript',
      status: 'SKIPPED',
      message: 'Not run — click Run Live Tests to run tsc.'
    };
    let lintCheck: CheckResult = options.editorChecks?.eslint ?? {
      name: 'ESLint',
      status: 'SKIPPED',
      message: 'Not run — click Run Live Tests to run linter.'
    };
    let unitTestsCheck: CheckResult = { name: 'Unit Tests', status: 'SKIPPED', message: 'Not run' };
    let buildCheck: CheckResult = { name: 'Build', status: 'SKIPPED', message: 'Not run' };

    if (options.runLiveTests) {
      // Find affected test files from changed files and downstream dependents
      const affectedTestFiles = new Set<string>();
      for (const f of filesToVerify) {
        if (graph.isTestFile(f.newPath)) {
          affectedTestFiles.add(path.resolve(repoRoot, f.newPath));
        }
      }
      for (const dep of impact.affectedFiles) {
        if (graph.isTestFile(dep)) {
          affectedTestFiles.add(path.isAbsolute(dep) ? dep : path.resolve(repoRoot, dep));
        }
      }

      const targetList = Array.from(affectedTestFiles);
      const testPromise =
        targetList.length > 0
          ? this.testRunner.runTargetedTests(repoRoot, targetList)
          : this.testRunner.runUnitTests(repoRoot);

      [tsCheck, lintCheck, unitTestsCheck, buildCheck] = await Promise.all([
        this.testRunner.runTypeScriptCheck(repoRoot),
        this.testRunner.runLint(repoRoot),
        testPromise,
        this.testRunner.runBuild(repoRoot)
      ]);
    }

    // 7. Calculate Verification Score
    const score = this.calculateVerificationScore({
      filesChanged: filesToVerify,
      risks: effectiveRisks,
      rules: ruleResults,
      untestedCallersCount: impact.untestedCallersCount,
      checks: { tsCheck, lintCheck, unitTestsCheck, buildCheck }
    });

    // 8. Determine Verdict
    const verdict = this.determineVerdict(
      score.total,
      effectiveRisks,
      ruleResults,
      {
        tsCheck,
        lintCheck,
        unitTestsCheck
      },
      config.thresholds
    );

    // Count test files touched
    const testsAdded = filesToVerify.filter(
      (f) => f.isNew && graph.isTestFile(f.newPath)
    ).length;
    const testsAffected = filesToVerify.filter((f) => graph.isTestFile(f.newPath)).length;

    const highRiskCount = effectiveRisks.filter((r) => r.severity === 'HIGH').length;
    const mediumRiskCount = effectiveRisks.filter((r) => r.severity === 'MEDIUM').length;
    const lowRiskCount = effectiveRisks.filter((r) => r.severity === 'LOW').length;

    const totalLinesAdded = filesToVerify.reduce((acc, f) => acc + f.addedLines.length, 0);
    const totalLinesDeleted = filesToVerify.reduce((acc, f) => acc + f.deletedLines.length, 0);

    const breakageRisks = this.computeBreakageRisks(impact, effectiveRisks, ruleResults);

    return {
      timestamp: new Date().toISOString(),
      repoRoot: activeRoot,
      branch,
      score,
      verdict,
      summary: {
        filesChanged: filesToVerify.length,
        linesAdded: totalLinesAdded,
        linesDeleted: totalLinesDeleted,
        symbolsAffected: impact.changedSymbols.length,
        apiRoutesAffected: impact.affectedRoutes.length,
        testsAdded,
        testsAffected,
        highRiskCount,
        mediumRiskCount,
        lowRiskCount
      },
      impact,
      risks: effectiveRisks,
      breakageRisks,
      rules: ruleResults,
      checks: {
        typescript: tsCheck,
        eslint: lintCheck,
        unitTests: unitTestsCheck,
        build: buildCheck
      }
    };
  }

  private calculateVerificationScore(params: {
    filesChanged: FileDiff[];
    risks: RiskFinding[];
    rules: { status: string }[];
    untestedCallersCount: number;
    checks: {
      tsCheck: CheckResult;
      lintCheck: CheckResult;
      unitTestsCheck: CheckResult;
      buildCheck: CheckResult;
    };
  }): VerificationScore {
    let currentScore = 100;
    const deductions: VerificationScore['deductions'] = [];

    // Deduct for High Risks (15 pts each, max 45)
    const highRisks = params.risks.filter((r) => r.severity === 'HIGH').length;
    if (highRisks > 0) {
      const deduction = Math.min(45, highRisks * 15);
      currentScore -= deduction;
      deductions.push({
        reason: `${highRisks} High Severity Risk(s) detected`,
        amount: deduction
      });
    }

    // Deduct for Medium Risks (7 pts each, max 28)
    const medRisks = params.risks.filter((r) => r.severity === 'MEDIUM').length;
    if (medRisks > 0) {
      const deduction = Math.min(28, medRisks * 7);
      currentScore -= deduction;
      deductions.push({
        reason: `${medRisks} Medium Severity Risk(s) detected`,
        amount: deduction
      });
    }

    // Deduct for Low Risks (2 pts each, max 10)
    const lowRisks = params.risks.filter((r) => r.severity === 'LOW').length;
    if (lowRisks > 0) {
      const deduction = Math.min(10, lowRisks * 2);
      currentScore -= deduction;
      deductions.push({
        reason: `${lowRisks} Low Severity Risk(s) detected`,
        amount: deduction
      });
    }

    // Deduct for Project Rule Violations (15 pts each)
    const violations = params.rules.filter((r) => r.status === 'VIOLATION').length;
    if (violations > 0) {
      const deduction = Math.min(30, violations * 15);
      currentScore -= deduction;
      deductions.push({
        reason: `${violations} Project Rule Violation(s)`,
        amount: deduction
      });
    }

    // Deduct for Rule Warnings (5 pts each)
    const warnings = params.rules.filter((r) => r.status === 'WARNING').length;
    if (warnings > 0) {
      const deduction = Math.min(10, warnings * 5);
      currentScore -= deduction;
      deductions.push({
        reason: `${warnings} Project Rule Warning(s)`,
        amount: deduction
      });
    }

    // Deduct for untested callers (up to 15 pts)
    if (params.untestedCallersCount > 0) {
      const deduction = Math.min(15, params.untestedCallersCount * 3);
      currentScore -= deduction;
      deductions.push({
        reason: `${params.untestedCallersCount} Affected Caller(s) without test coverage`,
        amount: deduction
      });
    }

    // Check failures
    if (params.checks.tsCheck.status === 'FAIL') {
      currentScore -= 20;
      deductions.push({ reason: 'TypeScript compilation failure', amount: 20 });
    }
    if (params.checks.lintCheck.status === 'FAIL') {
      currentScore -= 10;
      deductions.push({ reason: 'Linter reported errors', amount: 10 });
    }
    if (params.checks.unitTestsCheck.status === 'FAIL') {
      currentScore -= 25;
      deductions.push({ reason: 'Unit test suite failed', amount: 25 });
    }

    return {
      total: Math.max(0, Math.min(100, currentScore)),
      deductions
    };
  }

  private determineVerdict(
    score: number,
    risks: RiskFinding[],
    rules: { status: string }[],
    checks: {
      tsCheck: CheckResult;
      lintCheck: CheckResult;
      unitTestsCheck: CheckResult;
    },
    thresholds?: { minScore?: number; blockOnHighRisk?: boolean }
  ): VerificationVerdict {
    const minScore = thresholds?.minScore ?? 85;
    const blockOnHigh = thresholds?.blockOnHighRisk ?? true;
    const hasHighRisk = blockOnHigh ? risks.some((r) => r.severity === 'HIGH') : false;
    const hasRuleViolation = rules.some((r) => r.status === 'VIOLATION');
    const hasTestFailure = checks.unitTestsCheck.status === 'FAIL';
    const hasTsFailure = checks.tsCheck.status === 'FAIL';

    if (hasHighRisk || hasRuleViolation || hasTestFailure || hasTsFailure || score < 50) {
      return 'BLOCKED';
    }

    if (score < minScore || risks.some((r) => r.severity === 'MEDIUM')) {
      return 'NEEDS_REVIEW';
    }

    return 'READY_TO_SHIP';
  }

  private computeBreakageRisks(
    impact: ImpactAnalysis,
    risks: RiskFinding[],
    rules: RuleResult[]
  ): BreakageRiskItem[] {
    const breakage: BreakageRiskItem[] = [];

    // 1. Check for touched auth/session services affecting routes/callers
    const authSymbols = impact.changedSymbols.filter(
      (s) =>
        /auth|session|token|user|login|permission/i.test(s.symbolName) ||
        /auth|session/i.test(s.filePath)
    );
    for (const s of authSymbols) {
      if (s.callers.length > 0) {
        const untested = s.callers.filter((c) => !c.hasTest);
        breakage.push({
          id: `BRK-AUTH-${s.symbolName}`,
          severity: 'HIGH',
          area: 'Authentication & Session Flow',
          trigger: `Symbol '${s.symbolName}' was modified in ${path.basename(s.filePath)}.`,
          detail: `${s.callers.length} downstream caller(s) depend on this behavior.${
            untested.length > 0 ? ` ${untested.length} caller(s) lack automated test coverage.` : ''
          }`,
          affectedCallersOrRoutes: s.callers.map((c) => `${c.callerName} (${path.basename(c.filePath)})`),
          evidenceFile: s.filePath
        });
      }
    }

    // 2. Check for high risks on routes & logic (SQL injection, Missing Auth, Secrets)
    for (const r of risks.filter((r) => r.severity === 'HIGH')) {
      breakage.push({
        id: `BRK-RISK-${r.id}`,
        severity: 'HIGH',
        area: r.category === 'authorization' ? 'API Access Control' : 'Data Security',
        trigger: r.title,
        detail: r.description,
        affectedCallersOrRoutes: [path.basename(r.file)],
        evidenceFile: r.file,
        evidenceLine: r.line
      });
    }

    // 3. Check for rule violations (e.g. sensitive data exposure or ownership)
    for (const rule of rules.filter((res) => res.status === 'VIOLATION')) {
      breakage.push({
        id: `BRK-RULE-${rule.rule.id}`,
        severity: rule.rule.severity,
        area: 'Project Policy & Architecture',
        trigger: `Violated: "${rule.rule.title}"`,
        detail: rule.detectedMessage || rule.rule.description,
        affectedCallersOrRoutes: rule.file ? [path.basename(rule.file)] : [],
        evidenceFile: rule.file,
        evidenceLine: rule.line
      });
    }

    // 4. Untested Callers on Core Services
    const generalUntested = impact.changedSymbols.filter(
      (s) => !authSymbols.includes(s) && s.callers.some((c) => !c.hasTest)
    );
    for (const s of generalUntested.slice(0, 5)) {
      const untested = s.callers.filter((c) => !c.hasTest);
      breakage.push({
        id: `BRK-UNTESTED-${s.symbolName}`,
        severity: 'MEDIUM',
        area: 'Regression Vulnerability',
        trigger: `Modified '${s.symbolName}' has untested dependents.`,
        detail: `${untested.length} caller(s) do not have regression tests to verify that this change does not break them.`,
        affectedCallersOrRoutes: untested.map((c) => `${c.callerName} (${path.basename(c.filePath)})`),
        evidenceFile: s.filePath
      });
    }

    return breakage;
  }

  /**
   * Scans the workspace or git diff for risks and automatically applies
   * safe, deterministic code fixes.
   */
  public async fix(
    options: VerifyOptions & AutoFixEngineOptions = {}
  ): Promise<AutoFixSummary> {
    const report = await this.verify(options);
    const repoRoot = await this.gitService.getRepoRoot();
    return AutoFixEngine.applyFixes(repoRoot, report.risks, {
      dryRun: options.dryRun,
      ruleId: options.ruleId,
      workspaceRoot: repoRoot
    });
  }
}
