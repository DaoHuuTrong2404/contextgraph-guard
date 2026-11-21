import { computeFileBaseSeverity } from "./diffParser.ts";
import type {
	FileChange,
	GatePolicyConfig,
	GraphEdge,
	GraphNode,
	ImpactedNodeDetail,
	ServiceTier,
} from "./types.ts";

export const DEFAULT_GATE_POLICY: GatePolicyConfig = {
	blockThreshold: 75,
	warnThreshold: 35,
	blockOnHigh: false,
	hopAttenuationGamma: 0.72,
	criticalPathMultiplier: 1.25,
	noiseFloor: 0.05,
};

interface PropagationEdge {
	from: string;
	to: string;
	hopFactor: number;
}

export interface GraphPropagationResult {
	nodeMap: Map<string, GraphNode>;
	bestImpact: Map<string, number>;
	bestHop: Map<string, number>;
	bestPath: Map<string, string[]>;
	directImpactedNodes: ImpactedNodeDetail[];
	transitiveImpactedNodes: ImpactedNodeDetail[];
	cyclesDetected: string[][];
	downstreamCounts: Map<string, number>;
}

/**
 * Maps a repository file path to matching GraphNodes using glob-like prefix/wildcard
 * patterns defined in node.filePatterns.
 */
export function matchFileToNodes(
	filePath: string,
	nodes: GraphNode[],
): string[] {
	const normalized = filePath.replace(/\\/g, "/").toLowerCase();
	const matched: string[] = [];

	for (const node of nodes) {
		if (!node.filePatterns || node.filePatterns.length === 0) {
			continue;
		}
		for (const rawPattern of node.filePatterns) {
			const pattern = rawPattern.replace(/\\/g, "/").toLowerCase();
			if (pattern.endsWith("/**")) {
				const prefix = pattern.slice(0, -3);
				if (normalized.startsWith(prefix + "/") || normalized === prefix) {
					matched.push(node.id);
					break;
				}
			} else if (pattern.includes("*")) {
				const escaped = pattern
					.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
					.replace(/\*/g, ".*");
				if (new RegExp(`^${escaped}$`).test(normalized)) {
					matched.push(node.id);
					break;
				}
			} else if (normalized.includes(pattern)) {
				matched.push(node.id);
				break;
			}
		}
	}

	return matched;
}

/**
 * Converts structural dependency edges into directed failure-propagation edges.
 * - `depends_on` / `calls` / `consumes_event`: if target breaks, source is impacted (target -> source).
 * - `publishes_event` / `exposes_contract` / `feeds_into` / `blocks`: source -> target.
 */
export function buildRuntimeImpactEdges(
	edges: GraphEdge[],
	policy: GatePolicyConfig,
): PropagationEdge[] {
	const result: PropagationEdge[] = [];

	for (const edge of edges) {
		let from: string;
		let to: string;

		if (
			edge.kind === "depends_on" ||
			edge.kind === "calls" ||
			edge.kind === "consumes_event"
		) {
			from = edge.target;
			to = edge.source;
		} else if (
			edge.kind === "publishes_event" ||
			edge.kind === "exposes_contract" ||
			edge.kind === "feeds_into" ||
			edge.kind === "blocks"
		) {
			from = edge.source;
			to = edge.target;
		} else {
			continue;
		}

		const clampedWeight = Math.max(0.05, Math.min(1.0, edge.couplingWeight));
		const mult = edge.criticalPath ? policy.criticalPathMultiplier : 1.0;
		const hopFactor = Math.min(
			0.95,
			policy.hopAttenuationGamma * clampedWeight * mult,
		);

		result.push({ from, to, hopFactor });
	}

	return result;
}

/**
 * Tarjan's Strongly Connected Components algorithm to detect cyclic runtime dependencies.
 * Cycles with >=2 nodes (or self-loops) are returned sorted deterministically.
 */
export function detectStronglyConnectedCycles(
	nodeIds: string[],
	propEdges: PropagationEdge[],
): string[][] {
	const adj = new Map<string, string[]>();
	for (const id of nodeIds) {
		adj.set(id, []);
	}
	for (const e of propEdges) {
		if (!adj.has(e.from)) {
			adj.set(e.from, []);
		}
		adj.get(e.from)!.push(e.to);
	}

	let index = 0;
	const indices = new Map<string, number>();
	const lowlink = new Map<string, number>();
	const onStack = new Set<string>();
	const stack: string[] = [];
	const sccs: string[][] = [];

	function strongConnect(v: string): void {
		indices.set(v, index);
		lowlink.set(v, index);
		index += 1;
		stack.push(v);
		onStack.add(v);

		for (const w of adj.get(v) || []) {
			if (!indices.has(w)) {
				strongConnect(w);
				lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
			} else if (onStack.has(w)) {
				lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
			}
		}

		if (lowlink.get(v) === indices.get(v)) {
			const component: string[] = [];
			while (stack.length > 0) {
				const w = stack.pop()!;
				onStack.delete(w);
				component.push(w);
				if (w === v) {
					break;
				}
			}
			const hasSelfLoop =
				component.length === 1 &&
				(adj.get(component[0]) || []).includes(component[0]);
			if (component.length > 1 || hasSelfLoop) {
				sccs.push(component.sort());
			}
		}
	}

	for (const id of [...nodeIds].sort()) {
		if (!indices.has(id)) {
			strongConnect(id);
		}
	}

	return sccs;
}

/**
 * Runs attenuated max-product Dijkstra propagation across the runtime dependency graph.
 * Guaranteed O((V + E) log V) deterministic termination even on cyclic graphs because
 * every hopFactor is bounded <= 0.95 < 1.0.
 */
export function propagateBlastRadius(
	nodes: GraphNode[],
	edges: GraphEdge[],
	fileChanges: FileChange[],
	policyOverrides?: Partial<GatePolicyConfig>,
): GraphPropagationResult {
	const policy: GatePolicyConfig = {
		...DEFAULT_GATE_POLICY,
		...policyOverrides,
	};
	const nodeMap = new Map<string, GraphNode>();
	for (const n of nodes) {
		nodeMap.set(n.id, n);
	}

	const propEdges = buildRuntimeImpactEdges(edges, policy);
	const adj = new Map<string, PropagationEdge[]>();
	const downstreamCounts = new Map<string, number>();

	for (const n of nodes) {
		adj.set(n.id, []);
		downstreamCounts.set(n.id, 0);
	}
	for (const pe of propEdges) {
		if (!adj.has(pe.from)) {
			adj.set(pe.from, []);
		}
		adj.get(pe.from)!.push(pe);
		downstreamCounts.set(pe.from, (downstreamCounts.get(pe.from) || 0) + 1);
	}

	const bestImpact = new Map<string, number>();
	const bestHop = new Map<string, number>();
	const bestPath = new Map<string, string[]>();

	// Seed initial severity from changed files mapped to graph nodes
	for (const change of fileChanges) {
		const baseSeverity = computeFileBaseSeverity(change);
		if (baseSeverity <= 0) {
			continue;
		}
		const matchedNodeIds = matchFileToNodes(change.path, nodes);
		for (const nodeId of matchedNodeIds) {
			const prev = bestImpact.get(nodeId) ?? 0;
			if (baseSeverity > prev) {
				bestImpact.set(nodeId, baseSeverity);
				bestHop.set(nodeId, 0);
				bestPath.set(nodeId, [nodeId]);
			}
		}
	}

	// Max-first priority queue (array-backed for small/medium enterprise graphs; deterministic tie-break)
	interface QueueEntry {
		nodeId: string;
		impact: number;
		hop: number;
	}

	const queue: QueueEntry[] = [];
	for (const [nodeId, impact] of bestImpact.entries()) {
		queue.push({ nodeId, impact, hop: 0 });
	}

	while (queue.length > 0) {
		queue.sort(
			(a, b) =>
				b.impact - a.impact ||
				a.hop - b.hop ||
				a.nodeId.localeCompare(b.nodeId),
		);
		const current = queue.shift()!;
		const knownBest = bestImpact.get(current.nodeId) ?? 0;

		if (current.impact + 1e-12 < knownBest) {
			continue;
		}

		for (const edge of adj.get(current.nodeId) || []) {
			const candidateImpact = Number(
				(current.impact * edge.hopFactor).toFixed(8),
			);
			if (candidateImpact < policy.noiseFloor) {
				continue;
			}
			const prevTargetBest = bestImpact.get(edge.to) ?? 0;
			if (candidateImpact > prevTargetBest + 1e-9) {
				const nextHop = current.hop + 1;
				bestImpact.set(edge.to, candidateImpact);
				bestHop.set(edge.to, nextHop);
				bestPath.set(edge.to, [
					...(bestPath.get(current.nodeId) || [current.nodeId]),
					edge.to,
				]);
				queue.push({ nodeId: edge.to, impact: candidateImpact, hop: nextHop });
			}
		}
	}

	const directImpactedNodes: ImpactedNodeDetail[] = [];
	const transitiveImpactedNodes: ImpactedNodeDetail[] = [];

	for (const [nodeId, impact] of bestImpact.entries()) {
		const node = nodeMap.get(nodeId);
		if (!node) {
			continue;
		}
		const hop = bestHop.get(nodeId) ?? 0;
		const tier: ServiceTier = node.tier || "tier-2";
		const detail: ImpactedNodeDetail = {
			nodeId,
			label: node.label,
			kind: node.kind,
			tier,
			ownerTeamId: node.ownerTeamId,
			impactScore: Number(impact.toFixed(4)),
			hopDistance: hop,
			propagationPath: bestPath.get(nodeId) || [nodeId],
		};
		if (hop <= 1) {
			directImpactedNodes.push(detail);
		} else {
			transitiveImpactedNodes.push(detail);
		}
	}

	const sortByImpact = (a: ImpactedNodeDetail, b: ImpactedNodeDetail) =>
		b.impactScore - a.impactScore ||
		a.hopDistance - b.hopDistance ||
		a.nodeId.localeCompare(b.nodeId);

	directImpactedNodes.sort(sortByImpact);
	transitiveImpactedNodes.sort(sortByImpact);

	const cyclesDetected = detectStronglyConnectedCycles(
		nodes.map((n) => n.id),
		propEdges,
	);

	return {
		nodeMap,
		bestImpact,
		bestHop,
		bestPath,
		directImpactedNodes,
		transitiveImpactedNodes,
		cyclesDetected,
		downstreamCounts,
	};
}
