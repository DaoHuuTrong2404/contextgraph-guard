export type NodeKind =
	| "service"
	| "module"
	| "api-contract"
	| "schema"
	| "jira-issue"
	| "confluence-adr"
	| "team"
	| "component";

export type ServiceTier = "tier-0" | "tier-1" | "tier-2";

export type EdgeKind =
	| "depends_on"
	| "calls"
	| "consumes_event"
	| "publishes_event"
	| "exposes_contract"
	| "feeds_into"
	| "implements_adr"
	| "tracked_by"
	| "owned_by"
	| "blocks";

export type AdrStatus = "ACCEPTED" | "PROPOSED" | "DEPRECATED";

export type AdrRuleCode =
	| "NO_BREAKING_SCHEMA_WITHOUT_MIGRATION"
	| "FORBIDDEN_PUBLIC_EXPORT_REMOVAL"
	| "ZERO_DOWNTIME_DEPLOY_REQUIRED"
	| "IDEMPOTENCY_GUARD_REQUIRED"
	| "MULTI_TEAM_SIGNOFF_REQUIRED";

export type Severity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
export type MergeDecision = "PASS" | "WARN" | "BLOCK";

export interface GraphNode {
	id: string;
	label: string;
	kind: NodeKind;
	tier?: ServiceTier;
	ownerTeamId?: string;
	filePatterns?: string[];
	ari?: string;
	metadata?: Record<string, string | number | boolean>;
}

export interface GraphEdge {
	id: string;
	source: string;
	target: string;
	kind: EdgeKind;
	/** Coupling strength in (0, 1]. Higher means failure/change propagates more strongly. */
	couplingWeight: number;
	criticalPath?: boolean;
	contractVersion?: string;
}

export interface FileChange {
	path: string;
	isTestFile: boolean;
	linesAdded: number;
	linesDeleted: number;
	removedExports: string[];
	modifiedSignatures: string[];
	schemaBreakingChanges: string[];
	addedTestAssertions: number;
	touchedSymbols: string[];
}

export interface JiraContextIssue {
	key: string;
	summary: string;
	issueType: string;
	priority: "Lowest" | "Low" | "Medium" | "High" | "Highest" | "Critical";
	status: string;
	labels: string[];
	hasAcceptanceCriteria: boolean;
	blockedIssueKeys: string[];
	activeIncidentLinks: number;
	components: string[];
	ari?: string;
}

export interface ConfluenceAdrConstraint {
	pageId: string;
	title: string;
	spaceKey: string;
	status: AdrStatus;
	ruleCode: AdrRuleCode;
	hardBlock: boolean;
	boundNodeIds: string[];
	summary: string;
	url?: string;
}

export interface TeamworkOwnerNode {
	teamId: string;
	teamName: string;
	leadHandle: string;
	slackChannel?: string;
	onCallLoad: "NORMAL" | "ELEVATED" | "CRITICAL";
}

export interface GatePolicyConfig {
	blockThreshold: number;
	warnThreshold: number;
	blockOnHigh: boolean;
	hopAttenuationGamma: number;
	criticalPathMultiplier: number;
	noiseFloor: number;
}

export interface AnalysisInput {
	prId: string | number;
	prTitle: string;
	sourceBranch: string;
	targetBranch: string;
	authorTeamId: string;
	rawDiff?: string;
	fileChanges?: FileChange[];
	nodes: GraphNode[];
	edges: GraphEdge[];
	jiraIssues: JiraContextIssue[];
	adrs: ConfluenceAdrConstraint[];
	teams: TeamworkOwnerNode[];
	policy?: Partial<GatePolicyConfig>;
	dataSource?: "live-atlassian" | "demo-fixture";
}

export interface ImpactedNodeDetail {
	nodeId: string;
	label: string;
	kind: NodeKind;
	tier: ServiceTier;
	ownerTeamId?: string;
	impactScore: number;
	hopDistance: number;
	propagationPath: string[];
}

export interface ContractViolation {
	ruleCode: AdrRuleCode;
	adrPageId: string;
	adrTitle: string;
	hardBlock: boolean;
	nodeId: string;
	reason: string;
	remediation: string;
}

export interface ScoreBreakdown {
	structuralReachScore: number;
	apiContractBreakingScore: number;
	adrDriftScore: number;
	crossTeamCoordinationScore: number;
	verificationGapScore: number;
}

export interface CrossTeamImpact {
	teamId: string;
	teamName: string;
	leadHandle: string;
	onCallLoad: "NORMAL" | "ELEVATED" | "CRITICAL";
	impactedNodeIds: string[];
	maxImpact: number;
}

export interface BlastRadiusReport {
	prId: string;
	prTitle: string;
	dataSource: "live-atlassian" | "demo-fixture";
	analyzedAtIso: string;
	riskScore: number;
	rawScore: number;
	severity: Severity;
	mergeDecision: MergeDecision;
	hardInvariantViolated: boolean;
	scoreBreakdown: ScoreBreakdown;
	directImpactedNodes: ImpactedNodeDetail[];
	transitiveImpactedNodes: ImpactedNodeDetail[];
	cyclesDetected: string[][];
	contractViolations: ContractViolation[];
	crossTeamBlast: CrossTeamImpact[];
	fileChanges: FileChange[];
	jiraIssues: JiraContextIssue[];
	mitigationChecklist: string[];
	rovoExecutiveSummary: string;
}
