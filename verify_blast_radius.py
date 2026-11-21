"""
Independent first-principles mathematical verification & cross-language parity oracle
for ContextGraph Guard's Blast-Radius Propagation and 5-Axis Risk Scoring model.
Intended to be executed via:
  lambai_overlord.py --exec-file verify_blast_radius.py --lang python
"""

import heapq
import json
import math
import random
import subprocess
from pathlib import Path

PROJECT_DIR = Path(r"D:\Du-lieu-ung-dung\Temp\swarm-cuoc-thi\codegeist-forge")
if not (PROJECT_DIR / "src" / "engine").is_dir():
    PROJECT_DIR = Path(__file__).resolve().parent

GAMMA = 0.72
CRITICAL_MULT = 1.25
NOISE_FLOOR = 0.05


def py_tier_mult(tier: str) -> float:
    if tier == "tier-0":
        return 1.5
    if tier == "tier-1":
        return 1.2
    return 1.0


def py_propagate(nodes, edges, initial_impacts):
    """Independent Python priority-queue max-product propagation oracle."""
    prop_edges = []
    downstream = {n["id"]: 0 for n in nodes}
    adj = {n["id"]: [] for n in nodes}
    for e in edges:
        kind = e["kind"]
        if kind in ("depends_on", "calls", "consumes_event"):
            frm, to = e["target"], e["source"]
        elif kind in ("publishes_event", "exposes_contract", "feeds_into", "blocks"):
            frm, to = e["source"], e["target"]
        else:
            continue
        w = max(0.05, min(1.0, float(e["couplingWeight"])))
        mult = CRITICAL_MULT if e.get("criticalPath") else 1.0
        hf = min(0.95, GAMMA * w * mult)
        prop_edges.append((frm, to, hf))
        adj.setdefault(frm, []).append((to, hf))
        downstream[frm] = downstream.get(frm, 0) + 1

    best = {}
    hop = {}
    heap = []
    for nid, imp in initial_impacts.items():
        if imp > 0:
            best[nid] = imp
            hop[nid] = 0
            heapq.heappush(heap, (-imp, 0, nid))

    while heap:
        neg_imp, h, u = heapq.heappop(heap)
        cur = -neg_imp
        if cur + 1e-12 < best.get(u, 0.0):
            continue
        for v, hf in adj.get(u, []):
            cand = round(cur * hf, 8)
            if cand < NOISE_FLOOR:
                continue
            if cand > best.get(v, 0.0) + 1e-9:
                best[v] = cand
                hop[v] = h + 1
                heapq.heappush(heap, (-cand, h + 1, v))

    return best, hop, downstream, prop_edges


def py_tarjan_cycles(node_ids, prop_edges):
    adj = {nid: [] for nid in node_ids}
    for frm, to, _ in prop_edges:
        adj.setdefault(frm, []).append(to)

    idx = 0
    indices = {}
    low = {}
    on_stack = set()
    stack = []
    sccs = []

    def dfs(v):
        nonlocal idx
        indices[v] = low[v] = idx
        idx += 1
        stack.append(v)
        on_stack.add(v)
        for w in adj.get(v, []):
            if w not in indices:
                dfs(w)
                low[v] = min(low[v], low[w])
            elif w in on_stack:
                low[v] = min(low[v], indices[w])
        if low[v] == indices[v]:
            comp = []
            while stack:
                w = stack.pop()
                on_stack.remove(w)
                comp.append(w)
                if w == v:
                    break
            if len(comp) > 1 or (len(comp) == 1 and comp[0] in adj.get(comp[0], [])):
                sccs.append(sorted(comp))

    for nid in sorted(node_ids):
        if nid not in indices:
            dfs(nid)
    return sccs


def run_cross_language_parity():
    ts_cli = r"""
import { DEMO_SCENARIOS } from '../src/engine/sampleWorkspace.ts';
import { analyzeContextGraph } from '../src/engine/riskScorer.ts';
import { computeFileBaseSeverity, parseUnifiedDiff } from '../src/engine/diffParser.ts';
import { matchFileToNodes } from '../src/engine/graphAnalyzer.ts';

const out = DEMO_SCENARIOS.map((sc) => {
  const report = analyzeContextGraph(sc.input);
  const changes = parseUnifiedDiff(sc.input.rawDiff || '');
  const initialImpacts = {};
  for (const ch of changes) {
    const sev = computeFileBaseSeverity(ch);
    if (sev <= 0) continue;
    for (const nid of matchFileToNodes(ch.path, sc.input.nodes)) {
      initialImpacts[nid] = Math.max(initialImpacts[nid] || 0, sev);
    }
  }
  return {
    id: sc.id,
    nodes: sc.input.nodes,
    edges: sc.input.edges,
    initialImpacts,
    report,
  };
});
console.log(JSON.stringify(out));
"""
    tmp_runner = PROJECT_DIR / "tests" / "_tmp_parity.ts"
    tmp_runner.write_text(ts_cli, encoding="utf-8")
    try:
        proc = subprocess.run(
            ["node", str(tmp_runner)],
            cwd=str(PROJECT_DIR),
            capture_output=True,
            text=True,
            check=True,
        )
    finally:
        tmp_runner.unlink(missing_ok=True)

    ts_results = json.loads(proc.stdout)
    parity_report = []

    for item in ts_results:
        rep = item["report"]
        py_best, _, _, prop_edges = py_propagate(
            item["nodes"], item["edges"], item["initialImpacts"]
        )
        py_cycles = py_tarjan_cycles([n["id"] for n in item["nodes"]], prop_edges)

        ts_impacts = {
            d["nodeId"]: d["impactScore"]
            for d in (rep["directImpactedNodes"] + rep["transitiveImpactedNodes"])
        }

        assert set(py_best.keys()) == set(ts_impacts.keys()), (
            f"Node impact set mismatch in {item['id']}: {set(py_best.keys())} vs {set(ts_impacts.keys())}"
        )
        max_node_diff = 0.0
        for nid, py_val in py_best.items():
            diff = abs(round(py_val, 4) - ts_impacts[nid])
            max_node_diff = max(max_node_diff, diff)
            assert diff < 1e-6, (
                f"Impact score mismatch on {nid}: {py_val} vs {ts_impacts[nid]}"
            )

        # Verify structuralReachScore matches Python exact exponential formula
        node_map = {n["id"]: n for n in item["nodes"]}
        reach_sum = sum(
            round(val, 4) * py_tier_mult(node_map[nid].get("tier", "tier-2"))
            for nid, val in py_best.items()
        )
        impacted_set = set(py_best.keys())
        touched_cycles = sum(
            1 for scc in py_cycles if any(n in impacted_set for n in scc)
        )
        py_struct_score = round(
            min(
                30.0,
                30.0 * (1.0 - math.exp(-0.42 * reach_sum))
                + min(3.0, 1.5 * touched_cycles),
            ),
            2,
        )
        # Allow tiny 0.01 rounding delta from raw vs rounded 4-dec intermediate sum
        struct_delta = abs(
            py_struct_score - rep["scoreBreakdown"]["structuralReachScore"]
        )
        assert struct_delta <= 0.02, (
            f"Structural reach formula delta too large ({struct_delta}): py={py_struct_score} vs ts={rep['scoreBreakdown']['structuralReachScore']}"
        )

        # Verify total score equals sum of 5 axes clamped to [0, 100]
        bd = rep["scoreBreakdown"]
        axis_sum = round(
            min(
                100.0,
                bd["structuralReachScore"]
                + bd["apiContractBreakingScore"]
                + bd["adrDriftScore"]
                + bd["crossTeamCoordinationScore"]
                + bd["verificationGapScore"],
            ),
            2,
        )
        assert abs(axis_sum - rep["rawScore"]) < 1e-6
        assert rep["riskScore"] == round(rep["rawScore"])

        parity_report.append(
            {
                "scenario": item["id"],
                "tsRiskScore": rep["riskScore"],
                "decision": rep["mergeDecision"],
                "impactedNodes": len(ts_impacts),
                "cyclesDetected": len(py_cycles),
                "maxNodeImpactDelta": max_node_diff,
                "structuralReachDelta": round(struct_delta, 4),
            }
        )

    # Randomized fuzz verification on 50 random cyclic graphs (monotonicity & bounded decay)
    rng = random.Random(20261122)
    fuzz_trials = 50
    for _ in range(fuzz_trials):
        n_nodes = rng.randint(5, 16)
        nodes = [
            {"id": f"n{i}", "tier": rng.choice(["tier-0", "tier-1", "tier-2"])}
            for i in range(n_nodes)
        ]
        edges = []
        for _ in range(rng.randint(n_nodes, n_nodes * 3)):
            u, v = rng.randrange(n_nodes), rng.randrange(n_nodes)
            edges.append(
                {
                    "source": f"n{u}",
                    "target": f"n{v}",
                    "kind": rng.choice(["depends_on", "calls", "publishes_event"]),
                    "couplingWeight": rng.uniform(0.1, 1.0),
                    "criticalPath": rng.choice([True, False]),
                }
            )
        seed_impacts = {"n0": rng.uniform(0.2, 1.0)}
        best, hops, _, prop_edges = py_propagate(nodes, edges, seed_impacts)
        # Invariant 1: Every propagated node lies in [NOISE_FLOOR, 1.0]
        for nid, val in best.items():
            assert NOISE_FLOOR <= val <= 1.0 + 1e-9
            assert hops[nid] >= 0
        # Invariant 2: Adding a stronger seed impact never reduces any node's impact (monotonicity)
        seed_stronger = {"n0": min(1.0, seed_impacts["n0"] + 0.15)}
        best2, _, _, _ = py_propagate(nodes, edges, seed_stronger)
        for nid, val in best.items():
            assert best2.get(nid, 0.0) + 1e-9 >= val

    print(
        json.dumps(
            {
                "verification": "DUAL_ORACLE_PARITY_PASS",
                "scenariosVerified": len(parity_report),
                "fuzzGraphsVerified": fuzz_trials,
                "details": parity_report,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    run_cross_language_parity()
