export type FlowNode = {
  n: number;
  lane: string;
  kind: 'start' | 'step' | 'decision' | 'system' | 'link' | 'end';
  title: string;
  detail?: string;
  screen?: string;
  notify?: string;
  flow?: string;
  to?: (number | [number, string])[];
};
export type Flow = {
  code: string;
  group: string;
  title: string;
  types: string[];
  summary: string;
  parts: { title: string; nodes: FlowNode[] }[];
  rules: string[];
  related?: string[];
};
export type Planned = { code: string; title: string; doc: string };
export type KnownRoutes = { literals: Set<string>; prefixes: Set<string>; patterns: RegExp[] };

export const ROOT: string;
export function loadFlows(): Promise<{ flows: Flow[]; planned: Planned[] }>;
export function knownRoutes(root?: string): KnownRoutes;
export function routesIn(text: string | undefined): string[];
export function routeExists(route: string, known: KnownRoutes): boolean;
export function validate(
  flows: Flow[],
  planned: Planned[],
  known?: KnownRoutes,
): { errors: string[]; warns: string[] };
