/**
 * The synthetic benchmark: how long the frontend takes to take in a rule set and to match a
 * request against it, and how large the rule set is on the wire. benchmark/README.md says what is
 * measured and how; its figures are the ones the documentation quotes.
 *
 * Build the packages first (pnpm build): this imports their dist, as a site would.
 *
 *   pnpm bench                       1,000, 5,000 and 10,000 rules
 *   pnpm bench --rules 2000,50000    other sizes
 *   pnpm bench --quick               one small run, to check that the benchmark still works
 *   pnpm bench --json out.json       the figures as JSON too, in nanoseconds and bytes
 *
 * Every rule set goes through the contract's checks, and every request must get the rule it was
 * made for (or none) before anything is timed: a matcher that answers wrongly fails the run. The
 * figures themselves only inform; no threshold fails it. In GitHub Actions the tables also go to
 * the job summary.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { REQUEST_MIX, generateRequests, generateRules, rulesPayload, wireJson } from './lib/rules.mjs';
import {
	formatBytes,
	formatCount,
	formatMicroseconds,
	formatMilliseconds,
	percentile,
	summarize,
} from './lib/stats.mjs';

const root = new URL('../', import.meta.url);
const dist = (path) => new URL(`packages/astro-redirect-sync/dist/${path}`, root).href;
const { compileRules, matchRule } = await import(dist('matcher/index.js'));
const { rulesPayload: checkPayload } = await import(dist('wordpress.js'));

const { values: options } = parseArgs({
	options: {
		rules: { type: 'string', default: '1000,5000,10000' },
		requests: { type: 'string', default: '10000' },
		seed: { type: 'string', default: '1' },
		repeat: { type: 'string', default: '20' },
		json: { type: 'string' },
		quick: { type: 'boolean', default: false },
	},
});

function wholeNumber(name, value) {
	const number = Number(value);
	if (!Number.isSafeInteger(number) || number < 1) {
		throw new Error(`--${name} takes a whole number from 1, not ${JSON.stringify(value)}.`);
	}
	return number;
}

const sizes = options.quick ? [1000] : options.rules.split(',').map((size) => wholeNumber('rules', size.trim()));
const requestCount = options.quick ? 2000 : wholeNumber('requests', options.requests);
const repeat = options.quick ? 3 : wholeNumber('repeat', options.repeat);
const seed = wholeNumber('seed', options.seed);
/** Runs of the load and compile steps; the median is reported. */
const runs = options.quick ? 3 : 15;

const now = () => process.hrtime.bigint();

/** The median time, in nanoseconds, of `runs` calls of `step`, after two calls to warm up. */
async function medianTime(step) {
	await step();
	await step();
	const times = [];
	for (let i = 0; i < runs; i++) {
		const start = now();
		await step();
		times.push(Number(now() - start));
	}
	return percentile(
		times.sort((a, b) => a - b),
		50,
	);
}

/** Fails the run unless every request gets the rule it was made for, or none. */
function checkAnswers(index, requests) {
	for (const request of requests) {
		const answer = matchRule(index, request.url)?.ruleId ?? null;
		if (answer !== request.ruleId) {
			throw new Error(
				`${request.url} (${request.kind}) should match ${request.ruleId === null ? 'no rule' : `rule ${String(request.ruleId)}`}, ` +
					`but matched ${answer === null ? 'none' : `rule ${String(answer)}`}.`,
			);
		}
	}
}

async function measure(size) {
	const ruleSet = generateRules(size, seed);
	const requests = generateRequests(ruleSet, requestCount, seed + 1);
	const wire = wireJson(rulesPayload(ruleSet.rules));

	// What a site does with the rules endpoint's answer: parse it, check it against the contract
	// (the version is the SHA-256 of the rules), then index the rules.
	const payload = await checkPayload(JSON.parse(wire));
	const check = await medianTime(() => checkPayload(JSON.parse(wire)));
	const compile = await medianTime(() =>
		compileRules(payload.rules, {
			onWarning: (message) => {
				throw new Error(message);
			},
		}),
	);

	const index = compileRules(payload.rules);
	checkAnswers(index, requests);

	// Warm up, so the timings are of optimized code, as on a site that has been serving a while.
	let matched = 0;
	for (let pass = 0; pass < 3; pass++) {
		for (const request of requests) {
			if (matchRule(index, request.url) !== null) matched++;
		}
	}

	// Each request is matched `repeat` times in a row and timed as one, which keeps the timer's
	// own cost out of the figure; the per-request time is the average of those.
	const times = [];
	const byKind = Object.fromEntries(Object.keys(REQUEST_MIX).map((kind) => [kind, []]));
	for (const request of requests) {
		const start = now();
		for (let i = 0; i < repeat; i++) {
			if (matchRule(index, request.url) !== null) matched++;
		}
		const time = Number(now() - start) / repeat;
		times.push(time);
		byKind[request.kind].push(time);
	}
	if (matched === 0) {
		throw new Error('No request matched a rule.');
	}

	return {
		rules: size,
		regexRules: ruleSet.rules.filter((rule) => rule.regex).length,
		requests: requests.length,
		payload: { raw: Buffer.byteLength(wire), gzip: gzipSync(wire).length },
		check,
		compile,
		match: {
			...summarize(times),
			byKind: Object.fromEntries(
				Object.entries(byKind)
					.filter(([, kindTimes]) => kindTimes.length > 0)
					.map(([kind, kindTimes]) => [kind, { count: kindTimes.length, ...summarize(kindTimes) }]),
			),
		},
	};
}

function table(header, rows) {
	return [
		`| ${header.join(' | ')} |`,
		`| ${header.map((_, column) => (column === 0 ? '---' : '---:')).join(' | ')} |`,
		...rows.map((row) => `| ${row.join(' | ')} |`),
	].join('\n');
}

const environment = {
	node: process.version,
	cpu: cpus()[0]?.model.trim() ?? 'unknown CPU',
	platform: `${process.platform} ${process.arch}`,
};

const results = [];
for (const size of sizes) {
	process.stderr.write(`Measuring ${formatCount(size)} rules…\n`);
	results.push(await measure(size));
}

const kinds = Object.keys(REQUEST_MIX);
const markdown = [
	'### Redirect matching, synthetic rule sets',
	'',
	`Node ${environment.node} on ${environment.cpu} (${environment.platform}). Seed ${String(seed)}; ` +
		`${formatCount(requestCount)} requests per rule set, each matched ${String(repeat)} times. ` +
		'Payload: as the rules endpoint sends it, and gzipped at level 6. Check: parse the payload and check it ' +
		'against the contract, the SHA-256 version included. Compile: index the rules. Both medians.',
	'',
	table(
		['Rules', 'Regex rules', 'Payload', 'Gzipped', 'Check', 'Compile', 'Match p50', 'Match p99', 'Matches/s'],
		results.map((result) => [
			formatCount(result.rules),
			formatCount(result.regexRules),
			formatBytes(result.payload.raw),
			formatBytes(result.payload.gzip),
			formatMilliseconds(result.check),
			formatMilliseconds(result.compile),
			formatMicroseconds(result.match.p50),
			formatMicroseconds(result.match.p99),
			formatCount(1e9 / result.match.mean),
		]),
	),
	'',
	'Match time by kind of request, p50 / p99:',
	'',
	table(
		['Rules', ...kinds.map((kind) => `${kind[0].toUpperCase()}${kind.slice(1)}`)],
		results.map((result) => [
			formatCount(result.rules),
			...kinds.map((kind) => {
				const stats = result.match.byKind[kind];
				return stats === undefined ? '–' : `${formatMicroseconds(stats.p50)} / ${formatMicroseconds(stats.p99)}`;
			}),
		]),
	),
	'',
].join('\n');

process.stdout.write(`${markdown}\n`);
if (process.env.GITHUB_STEP_SUMMARY) {
	appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}
if (options.json !== undefined) {
	writeFileSync(options.json, `${JSON.stringify({ ...environment, seed, repeat, results }, null, '\t')}\n`);
}
