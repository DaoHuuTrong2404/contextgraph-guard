import { register } from "node:module";

const hookSource = `
const MOCK_MODULES = new Set([
  '@forge/api',
  '@forge/kvs',
  '@forge/resolver',
  '@forge/react',
  '@forge/bridge',
]);

export async function resolve(specifier, context, nextResolve) {
  if (MOCK_MODULES.has(specifier)) {
    return {
      shortCircuit: true,
      url: 'forge-mock://' + encodeURIComponent(specifier),
    };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\\.[a-z0-9]+$/i.test(specifier)) {
    try {
      return await nextResolve(specifier + '.ts', context);
    } catch {}
    try {
      return await nextResolve(specifier + '.tsx', context);
    } catch {}
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (!url.startsWith('forge-mock://')) {
    return nextLoad(url, context);
  }
  const modName = decodeURIComponent(url.slice('forge-mock://'.length));
  if (modName === '@forge/api') {
    return {
      shortCircuit: true,
      format: 'module',
      source: \`
        globalThis.__forgeMockState = globalThis.__forgeMockState || {
          kvs: new Map(),
          jiraResponses: new Map(),
          confluenceResponses: [],
          bitbucketDiffs: new Map(),
          teamworkEdges: [],
          calls: []
        };
        export function route(strings, ...values) {
          return strings.reduce((acc, s, i) => acc + s + (values[i] ?? ''), '');
        }
        function makeRes(ok, status, data, textVal) {
          return {
            ok,
            status,
            json: async () => data,
            text: async () => textVal ?? JSON.stringify(data),
          };
        }
        const client = {
          requestJira: async (path) => {
            globalThis.__forgeMockState.calls.push({ api: 'jira', path });
            for (const [k, v] of globalThis.__forgeMockState.jiraResponses.entries()) {
              if (String(path).includes(k)) return makeRes(true, 200, v);
            }
            return makeRes(false, 404, { error: 'Not found' });
          },
          requestConfluence: async (path) => {
            globalThis.__forgeMockState.calls.push({ api: 'confluence', path });
            return makeRes(true, 200, { results: globalThis.__forgeMockState.confluenceResponses });
          },
          requestGraph: async (query, vars) => {
            globalThis.__forgeMockState.calls.push({ api: 'twg', vars });
            return makeRes(true, 200, {
              data: { graphStore: { cypherQuery: { edges: globalThis.__forgeMockState.teamworkEdges } } }
            });
          },
          requestTeamworkGraph: async (query, vars) => {
            globalThis.__forgeMockState.calls.push({ api: 'twg', vars });
            return makeRes(true, 200, {
              data: { graphStore: { cypherQuery: { edges: globalThis.__forgeMockState.teamworkEdges } } }
            });
          },
          requestBitbucket: async (path) => {
            globalThis.__forgeMockState.calls.push({ api: 'bitbucket', path });
            const p = String(path);
            if (p.endsWith('/diff')) {
              const diff = globalThis.__forgeMockState.bitbucketDiffs.get('latest') || '';
              return makeRes(true, 200, {}, diff);
            }
            return makeRes(true, 200, {
              title: '[PAY-412] Drop currency_cents column',
              source: { branch: { name: 'feat/pay-412-drop' } },
              destination: { branch: { name: 'main' } }
            });
          }
        };
        export async function fetch(url, opts) {
          globalThis.__forgeMockState.calls.push({ api: 'fetch', url, opts });
          return makeRes(false, 503, {});
        }
        export default {
          asUser: () => client,
          asApp: () => client,
        };
      \`
    };
  }
  if (modName === '@forge/kvs') {
    return {
      shortCircuit: true,
      format: 'module',
      source: \`
        globalThis.__forgeMockState = globalThis.__forgeMockState || { kvs: new Map() };
        export const kvs = {
          get: async (k) => globalThis.__forgeMockState.kvs.get(k),
          set: async (k, v) => { globalThis.__forgeMockState.kvs.set(k, v); },
          delete: async (k) => { globalThis.__forgeMockState.kvs.delete(k); },
        };
      \`
    };
  }
  if (modName === '@forge/resolver') {
    return {
      shortCircuit: true,
      format: 'module',
      source: \`
        export default class Resolver {
          constructor() { this.defs = {}; }
          define(name, fn) { this.defs[name] = fn; }
          getDefinitions() { return this.defs; }
        }
      \`
    };
  }
  return {
    shortCircuit: true,
    format: 'module',
    source: 'export default {}; export const invoke = async () => ({});'
  };
}
`;

register(
	`data:text/javascript;base64,${Buffer.from(hookSource).toString("base64")}`,
	import.meta.url,
);
