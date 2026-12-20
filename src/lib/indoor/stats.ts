// Player figures. digestOf() boils one match down to a small record (who won, each innings,
// one line per batter, bowler and fielder) that is stored with the match score. A tournament
// adds those records up, so its table and stats never have to replay every ball.
// Plain types only (no enums): the tests run this file directly with Node's type stripping.

import type { EndReason, MatchState, Player, TeamIndex } from './engine.ts';
import { teamTotal } from './engine.ts';
import type { DismissalKind } from './rules.ts';
import { nameKey, nearName } from './names.ts';

// Short keys: this travels with every score update.
// i: batted (1) or not (0). r: runs as on the card (after wicket penalties). s: runs off the bat.
// b: balls. o: times out. x: boundary hits. f, sx: how many of those were fours and sixes
// (missing on records made before fours and sixes were counted).
export type BatLine = { id: string; n: string; t: TeamIndex; i: 0 | 1; r: number; s: number; b: number; o: number; x: number; f?: number; sx?: number };
// b: legal balls. r: runs conceded. w: wickets. wd, nb: wides and no balls bowled.
export type BowlLine = { id: string; n: string; t: TeamIndex; b: number; r: number; w: number; wd: number; nb: number };
// c: catches. ro: run outs. st: stumpings.
export type FieldLine = { id: string; n: string; t: TeamIndex; c: number; ro: number; st: number };
// t: batting team. r: runs (penalties included, can be negative). w: wickets. b: legal balls
// faced. q: balls the innings was allowed. e: how it ended.
export type DigestInnings = { t: TeamIndex; r: number; w: number; b: number; q: number; e: EndReason | null };

export type MatchDigest = {
  v: 1 | 2; // 2: batting lines carry fours and sixes
  teams: [string | null, string | null]; // tournament team ids, in setup order
  bpo: number;
  complete: boolean;
  winner: TeamIndex | null; // null while live, and for a tie
  inn: DigestInnings[];
  bat: BatLine[];
  bowl: BowlLine[];
  field: FieldLine[];
};

const CATCHES: DismissalKind[] = ['caught', 'caughtOffWall', 'caughtOffKeeperWall', 'ceilingCaught'];

// Dismissals where someone in the field did the work, so the scorer is asked who.
export const FIELDED: DismissalKind[] = [...CATCHES, 'runOut', 'stumped'];

export function digestOf(state: MatchState): MatchDigest {
  const bat: BatLine[] = [];
  const bowl: BowlLine[] = [];
  const fielders = new Map<string, FieldLine>();

  for (const inn of state.innings) {
    for (const p of state.teams[inn.batting].players) {
      const b = inn.batters[p.id];
      if (!b) continue;
      bat.push({ id: p.id, n: p.name, t: inn.batting, i: b.visits > 0 ? 1 : 0, r: b.runs, s: b.scored, b: b.balls, o: b.outs, x: b.boundaries, f: b.fours, sx: b.sixes });
    }
    for (const id of inn.bowlingOrder) {
      const l = inn.bowlers[id];
      bowl.push({ id, n: l.name, t: inn.bowling, b: l.balls, r: l.runs, w: l.wickets, wd: l.wides, nb: l.noBalls });
    }
    for (const over of inn.overs) {
      for (const ball of over.balls) {
        const w = ball.dismissedId ? ball.value.wicket : null;
        if (!w?.fielderId || !FIELDED.includes(w.kind)) continue;
        const who = state.teams[inn.bowling].players.find((p) => p.id === w.fielderId);
        if (!who) continue;
        const line = fielders.get(who.id) ?? { id: who.id, n: who.name, t: inn.bowling, c: 0, ro: 0, st: 0 };
        if (w.kind === 'runOut') line.ro += 1;
        else if (w.kind === 'stumped') line.st += 1;
        else line.c += 1;
        fielders.set(who.id, line);
      }
    }
  }

  return {
    v: 2,
    teams: [state.setup.teams[0].id ?? null, state.setup.teams[1].id ?? null],
    bpo: state.rules.match.ballsPerOver,
    complete: state.status === 'complete',
    winner: state.result?.winner ?? null,
    inn: state.innings
      .filter((inn) => inn.index === 0 || inn.legalBalls > 0 || inn.complete)
      .map((inn) => ({ t: inn.batting, r: teamTotal(state, inn.batting), w: inn.wickets, b: inn.legalBalls, q: inn.oversLimit * state.rules.match.ballsPerOver, e: inn.endReason })),
    bat,
    bowl,
    field: [...fielders.values()],
  };
}

type OldSummary = { innings: { team: string; total: number; wickets: number; overs: string }[]; result: string | null };

// A stand in for a finished match that has no digest (scored before tournaments existed): the
// totals and the winner, no player lines. Overs text "7.4" is read as 7 overs and 4 balls.
export function digestFromSummary(summary: OldSummary, teamA: string, complete: boolean, bpo = 6): MatchDigest {
  const balls = (overs: string) => {
    const [o, b] = overs.split('.').map((x) => Number(x) || 0);
    return o * bpo + b;
  };
  const inn: DigestInnings[] = summary.innings.map((i) => {
    const b = balls(i.overs);
    return { t: i.team === teamA ? 0 : 1, r: i.total, w: i.wickets, b, q: b, e: null };
  });
  let winner: TeamIndex | null = null;
  if (complete && inn.length === 2 && inn[0].r !== inn[1].r) winner = inn[0].r > inn[1].r ? inn[0].t : inn[1].t;
  return { v: 1, teams: [null, null], bpo, complete, winner, inn, bat: [], bowl: [], field: [] };
}

// Balls an innings counts for in net run rate: the balls actually faced, except that a side
// bowled out, or an innings ended by hand, is charged everything it was allowed.
export function chargedBalls(inn: DigestInnings): number {
  return inn.e === 'allOut' || inn.e === 'declared' ? Math.max(inn.q, inn.b) : inn.b;
}

// ---- Adding a tournament up ----

type Alias = { name: string; id?: string };
type Squad = (Player & { aka?: Alias[] })[];
export type StatsTeam = { id: string; name: string; squad: Squad };
// One counted match: its digest and the tournament teams that played it, in setup order.
export type StatsMatch = { digest: MatchDigest; teams: [string | null, string | null] };

export type PlayerTotals = {
  key: string;
  name: string;
  teamId: string;
  team: string;
  matches: number;
  seen: number[]; // which of the matches given to aggregate() the player was in
  // boundaries is every boundary hit. fours and sixes are the split. unsplit is the part of
  // boundaries that comes from games whose record does not have the split yet.
  bat: { innings: number; runs: number; scored: number; balls: number; outs: number; best: number | null; boundaries: number; fours: number; sixes: number; unsplit: number };
  bowl: { innings: number; balls: number; runs: number; wickets: number; wides: number; noBalls: number; best: { w: number; r: number } | null };
  field: { catches: number; runOuts: number; stumpings: number };
  mvp: number;
};

// Most valuable player points. Simple on purpose, and printed under the table.
export const MVP = { run: 1, wicket: 10, fielding: 5 };
export const mvpPoints = (p: Pick<PlayerTotals, 'bat' | 'bowl' | 'field'>) =>
  p.bat.runs * MVP.run + p.bowl.wickets * MVP.wicket + (p.field.catches + p.field.runOuts + p.field.stumpings) * MVP.fielding;

const better = (a: { w: number; r: number }, b: { w: number; r: number } | null) => !b || a.w > b.w || (a.w === b.w && a.r < b.r);

// One record per player per team. A player is matched by the id their tournament squad gave
// them. A late arrival typed in by hand has a new id, so they are matched by name instead.
// Spellings the organiser has merged (aka) count for the squad member they were merged into.
export function aggregate(matches: StatsMatch[], teams: StatsTeam[]): PlayerTotals[] {
  const byId = new Map(teams.map((t) => [t.id, t]));
  const out = new Map<string, PlayerTotals>();
  const get = (teamId: string, id: string, name: string): PlayerTotals => {
    const team = byId.get(teamId);
    const k = nameKey(name);
    const squad = team?.squad ?? [];
    const member =
      squad.find((p) => p.id === id) ?? squad.find((p) => p.aka?.some((a) => a.id === id)) ?? squad.find((p) => nameKey(p.name) === k) ?? squad.find((p) => p.aka?.some((a) => nameKey(a.name) === k));
    const key = member ? `${teamId}:${member.id}` : `${teamId}:~${nameKey(name)}`;
    let p = out.get(key);
    if (!p) {
      p = {
        key,
        name: member?.name ?? name,
        teamId,
        team: team?.name ?? '',
        matches: 0,
        seen: [],
        bat: { innings: 0, runs: 0, scored: 0, balls: 0, outs: 0, best: null, boundaries: 0, fours: 0, sixes: 0, unsplit: 0 },
        bowl: { innings: 0, balls: 0, runs: 0, wickets: 0, wides: 0, noBalls: 0, best: null },
        field: { catches: 0, runOuts: 0, stumpings: 0 },
        mvp: 0,
      };
      out.set(key, p);
    }
    return p;
  };

  matches.forEach((m, index) => {
    const played = new Set<string>();
    const teamOf = (t: TeamIndex) => m.teams[t] ?? m.digest.teams[t];
    for (const l of m.digest.bat) {
      const teamId = teamOf(l.t);
      if (!teamId) continue;
      const p = get(teamId, l.id, l.n);
      played.add(p.key);
      if (!l.i) continue;
      p.bat.innings += 1;
      p.bat.runs += l.r;
      p.bat.scored += l.s;
      p.bat.balls += l.b;
      p.bat.outs += l.o;
      p.bat.boundaries += l.x;
      if (l.f == null || l.sx == null) p.bat.unsplit += l.x;
      else {
        p.bat.fours += l.f;
        p.bat.sixes += l.sx;
      }
      if (p.bat.best == null || l.r > p.bat.best) p.bat.best = l.r;
    }
    for (const l of m.digest.bowl) {
      const teamId = teamOf(l.t);
      if (!teamId) continue;
      const p = get(teamId, l.id, l.n);
      played.add(p.key);
      p.bowl.innings += 1;
      p.bowl.balls += l.b;
      p.bowl.runs += l.r;
      p.bowl.wickets += l.w;
      p.bowl.wides += l.wd;
      p.bowl.noBalls += l.nb;
      if (better({ w: l.w, r: l.r }, p.bowl.best)) p.bowl.best = { w: l.w, r: l.r };
    }
    for (const l of m.digest.field) {
      const teamId = teamOf(l.t);
      if (!teamId) continue;
      const p = get(teamId, l.id, l.n);
      played.add(p.key);
      p.field.catches += l.c;
      p.field.runOuts += l.ro;
      p.field.stumpings += l.st;
    }
    for (const key of played) {
      const p = out.get(key)!;
      p.matches += 1;
      p.seen.push(index);
    }
  });

  const list = [...out.values()];
  for (const p of list) p.mvp = mvpPoints(p);
  return list;
}

export const strikeRate = (p: PlayerTotals) => (p.bat.balls ? (100 * p.bat.scored) / p.bat.balls : 0);
export const economy = (p: PlayerTotals, bpo: number) => (p.bowl.balls ? (p.bowl.runs * bpo) / p.bowl.balls : 0);
export const dismissals = (p: PlayerTotals) => p.field.catches + p.field.runOuts + p.field.stumpings;

// How much a player must have done to appear in a rate table (strike rate, economy), so one
// lucky over does not top the list. Grows with the tournament: games is the number of finished
// games per team on average.
export function thresholds(games: number, bpo: number): { balls: number; bowled: number } {
  const g = Math.max(1, Math.round(games));
  return { balls: Math.max(6, 3 * g), bowled: Math.max(bpo, Math.ceil(g / 2) * bpo) };
}

type Board = 'runs' | 'strikeRate' | 'wickets' | 'economy' | 'fielding' | 'mvp' | 'boundaries';
export type BoundaryOrder = 'sixes' | 'fours' | 'total';

// The players for one table, best first. Rate tables leave out anyone under the threshold.
// by: what the boundaries table is ordered by (sixes when not given).
export function leaders(players: PlayerTotals[], board: Board, opts: { bpo: number; games: number; by?: BoundaryOrder }): PlayerTotals[] {
  const min = thresholds(opts.games, opts.bpo);
  const by = (score: (p: PlayerTotals) => number, tie: (p: PlayerTotals) => number) => (a: PlayerTotals, b: PlayerTotals) => score(b) - score(a) || tie(b) - tie(a) || a.name.localeCompare(b.name);
  switch (board) {
    case 'runs':
      return players.filter((p) => p.bat.innings > 0).sort(by((p) => p.bat.runs, (p) => -p.bat.balls));
    case 'strikeRate':
      return players.filter((p) => p.bat.balls >= min.balls).sort(by(strikeRate, (p) => p.bat.runs));
    case 'wickets':
      return players.filter((p) => p.bowl.balls > 0).sort(by((p) => p.bowl.wickets, (p) => -economy(p, opts.bpo)));
    case 'economy':
      return players.filter((p) => p.bowl.balls >= min.bowled).sort(by((p) => -economy(p, opts.bpo), (p) => p.bowl.wickets));
    case 'fielding':
      return players.filter((p) => dismissals(p) > 0).sort(by(dismissals, (p) => p.field.catches));
    case 'mvp':
      return players.filter((p) => p.matches > 0).sort(by((p) => p.mvp, (p) => p.bat.runs));
    case 'boundaries': {
      const hit = players.filter((p) => p.bat.boundaries > 0);
      if (opts.by === 'fours') return hit.sort(by((p) => p.bat.fours, (p) => p.bat.sixes * 1000 + p.bat.boundaries));
      if (opts.by === 'total') return hit.sort(by((p) => p.bat.boundaries, (p) => p.bat.sixes));
      return hit.sort(by((p) => p.bat.sixes, (p) => p.bat.fours * 1000 + p.bat.boundaries));
    }
  }
}

// Who has hit the most of something, with everyone level on it named together. Empty when
// nobody has one.
export function most(players: PlayerTotals[], count: (p: PlayerTotals) => number): { n: number; players: PlayerTotals[] } {
  const n = Math.max(0, ...players.map(count));
  return { n, players: n > 0 ? players.filter((p) => count(p) === n).sort((a, b) => a.name.localeCompare(b.name)) : [] };
}

// A match record made before something new was counted can be brought up to date by replaying
// the match's balls. This is the check that makes that safe: the replayed record is only used
// when it says exactly what the stored one says, for everything the stored one has. A match
// whose last balls never reached the server replays to a different score, and is left alone.
export function upgradeDigest(stored: MatchDigest, replayed: MatchDigest): MatchDigest | null {
  // Field by field, not as text: the database hands a stored record back with its keys in a
  // different order.
  const same = <T>(a: T[], b: T[], key: (x: T) => unknown[]) => a.length === b.length && a.every((x, i) => JSON.stringify(key(x)) === JSON.stringify(key(b[i])));
  if (stored.complete !== replayed.complete || stored.winner !== replayed.winner || stored.bpo !== replayed.bpo) return null;
  if (!same(stored.inn, replayed.inn, (i) => [i.t, i.r, i.w, i.b, i.q, i.e])) return null;
  if (!same(stored.bat, replayed.bat, (l) => [l.id, l.t, l.i, l.r, l.s, l.b, l.o, l.x])) return null;
  if (!same(stored.bowl, replayed.bowl, (l) => [l.id, l.t, l.b, l.r, l.w, l.wd, l.nb])) return null;
  if (!same(stored.field, replayed.field, (l) => [l.id, l.t, l.c, l.ro, l.st])) return null;
  // The tournament teams come from the stored record: the replay reads the same setup, but the
  // stored one is what the table has been using.
  return { ...replayed, teams: stored.teams };
}

// Does this record lack something a current one has?
export const isOldDigest = (d: MatchDigest) => d.v < 2 && d.bat.length > 0;

// ---- One player, two spellings ----
// "Thilak" in the squad and "Tilak" typed in late are two records until the organiser says they
// are one person. Nothing in a scored match is rewritten: the squad member simply gains an
// "also known as" entry, and every table adds the two up from then on.

// The part of a player key after the team: a squad id, or "~" and a spelling.
const ownPart = (key: string) => key.slice(key.indexOf(':') + 1);

// Games both records appear in. The same person cannot bat twice in one game, so any shared
// game means these are probably two different people.
export function sharedGames(a: PlayerTotals, b: PlayerTotals): number {
  return a.seen.filter((i) => b.seen.includes(i)).length;
}

// The squad after merging `other` into `keep` (both from the same team). keep stays, with its
// spelling. other stops being a record of its own.
export function mergeSpellings(squad: Squad, keep: Pick<PlayerTotals, 'key' | 'name'>, other: Pick<PlayerTotals, 'key' | 'name'>, makeId: () => string): Squad {
  const keepPart = ownPart(keep.key);
  const otherPart = ownPart(other.key);
  if (keepPart === otherPart) return squad;
  const gone = otherPart.startsWith('~') ? null : squad.find((p) => p.id === otherPart);
  const extra: Alias[] = gone ? [{ name: gone.name, id: gone.id }, ...(gone.aka ?? [])] : [{ name: other.name }];
  const rest = squad.filter((p) => p !== gone);
  // A name that was only ever typed in becomes a squad member, so it can hold the other spelling.
  const target = rest.find((p) => p.id === keepPart) ?? { id: makeId(), name: keep.name };
  const aka = [...(target.aka ?? [])];
  for (const a of extra) {
    const known = aka.some((x) => (a.id ? x.id === a.id : !x.id && nameKey(x.name) === nameKey(a.name)));
    if (!known && !(nameKey(a.name) === nameKey(target.name) && !a.id)) aka.push(a);
  }
  const merged = { ...target, aka };
  return rest.some((p) => p.id === target.id) ? rest.map((p) => (p.id === target.id ? merged : p)) : [...rest, merged];
}

// Undoes one merge: the spelling is its own record again. If it was a squad entry before the
// merge, that entry comes back.
export function splitSpelling(squad: Squad, playerId: string, alias: Alias): Squad {
  const same = (x: Alias) => (alias.id ? x.id === alias.id : !x.id && nameKey(x.name) === nameKey(alias.name));
  const out: Squad = squad.map((p) => {
    if (p.id !== playerId || !p.aka) return p;
    const aka = p.aka.filter((x) => !same(x));
    if (aka.length) return { ...p, aka };
    return { id: p.id, name: p.name };
  });
  if (alias.id && !out.some((p) => p.id === alias.id)) out.push({ id: alias.id, name: alias.name });
  return out;
}

// Everyone a team has: the players with figures, plus squad members who have not played yet
// (with empty figures), so a correct spelling in the squad can be the name that is kept.
export function roster(players: PlayerTotals[], teams: StatsTeam[]): PlayerTotals[] {
  const out = [...players];
  for (const t of teams) {
    for (const p of t.squad) {
      const key = `${t.id}:${p.id}`;
      if (out.some((x) => x.key === key)) continue;
      out.push({
        key,
        name: p.name,
        teamId: t.id,
        team: t.name,
        matches: 0,
        seen: [],
        bat: { innings: 0, runs: 0, scored: 0, balls: 0, outs: 0, best: null, boundaries: 0, fours: 0, sixes: 0, unsplit: 0 },
        bowl: { innings: 0, balls: 0, runs: 0, wickets: 0, wides: 0, noBalls: 0, best: null },
        field: { catches: 0, runOuts: 0, stumpings: 0 },
        mvp: 0,
      });
    }
  }
  return out;
}

// Pairs in one team whose names look like the same person, the one to keep first: the squad
// member if there is one, otherwise whoever has played more. Left out: pairs that share a game,
// and two squad members (the organiser entered both on purpose, like Arun and Varun).
export function likelyDuplicates(players: PlayerTotals[]): [PlayerTotals, PlayerTotals][] {
  const out: [PlayerTotals, PlayerTotals][] = [];
  const typed = (p: PlayerTotals) => ownPart(p.key).startsWith('~');
  for (let i = 0; i < players.length; i += 1) {
    for (let j = i + 1; j < players.length; j += 1) {
      const [a, b] = [players[i], players[j]];
      if (a.teamId !== b.teamId || sharedGames(a, b) > 0 || (!typed(a) && !typed(b))) continue;
      if (!nearName(a.name, [b.name]) && !nearName(b.name, [a.name])) continue;
      const aFirst = typed(a) !== typed(b) ? !typed(a) : a.matches !== b.matches ? a.matches > b.matches : a.name.length >= b.name.length;
      out.push(aFirst ? [a, b] : [b, a]);
    }
  }
  return out;
}
