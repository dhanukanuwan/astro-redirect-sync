# Benchmark

How large a rule set is on the wire, how long a site takes to take it in, and how long matching a
request takes. All rules and requests are invented, from a fixed seed, so every run measures the
same data.

```sh
pnpm bench                     # 1,000, 5,000 and 10,000 rules; builds the packages first
pnpm bench --rules 2000,50000  # other sizes
pnpm bench --requests 20000    # more requests per rule set (default 10,000)
pnpm bench --seed 2            # another rule set and other requests (default 1)
pnpm bench --json out.json     # the figures as JSON too, in nanoseconds and bytes
node benchmark/run.mjs --quick # one small run, to check that it still works (pnpm check runs it)
```

CI runs `pnpm bench` on every pull request and push to `main`. The tables go to the job summary
and the JSON to an artifact named `benchmark-results`. The figures only inform: no threshold fails
the job. A wrong answer from the matcher does.

## The rule sets

`lib/rules.mjs` makes them, with the mix a large marketing site collects over years of moved and
renamed pages. Paths come from a list of common words, such as `/blog/2019/annual-growth-report/`.
Targets are other paths, or the reserved example domains.

| Kind  | Share | What                                                                                     |
| ----- | ----: | ---------------------------------------------------------------------------------------- |
| Exact |   88% | A path. Most ignore case and a trailing slash, as new Redirection sites do               |
| Query |   10% | A path with a query: `exact` and `exactorder` name one, `ignore` and `pass` take any     |
| Regex |    2% | Patterns for old URL schemes, such as `^/legacy-news-12/(\d{4})/(\d{2})/([a-z0-9-]+)/?$` |

Statuses are mostly 301, with some 302, 307 and 308. No two rules share a path, so each request has
one right answer.

## The requests

| Kind  | Share | What                                                                       |
| ----- | ----: | -------------------------------------------------------------------------- |
| Miss  |   70% | A page no rule redirects, some with campaign parameters, and the home page |
| Exact |   22% | An exact rule's path, sometimes with the trailing slash or case changed    |
| Query |    4% | A query rule's path and query                                              |
| Regex |    4% | A URL one regex rule matches                                               |

Most requests are misses because the middleware sees every request for a page, and most pages
aren't redirected.

## What is measured

- **Payload:** the rules endpoint's answer as WordPress's REST API sends it (every `/` escaped as
  `\/`), raw and gzipped at level 6.
- **Check:** what a site does with that answer: parse the JSON, check it against the contract, and
  check that its version is the SHA-256 of its rules. The median of 15 runs.
- **Compile:** indexing the rules for matching (`compileRules()`). The median of 15 runs.
- **Match:** `matchRule()` for each request, after three passes to warm up. Each request is matched
  20 times in a row and timed as one, which keeps the timer's own cost out; its time is the
  average. The tables give the p50 and p99 over all requests, and by kind.

Before timing, every rule set passes the contract's checks, compiles without a warning, and every
request gets the rule it was made for, or none.

Every request is tried against every regex rule that comes before its match in Redirection's order,
and a miss against all of them, as Redirection does. So the time to match grows with the number of
regex rules, not with the number of rules.

## Results

From the CI run of 2027-01-01, on a GitHub-hosted `ubuntu-latest` runner (AMD EPYC 9V74, Node
24.24.0), seed 1:

|  Rules | Regex rules |  Payload |  Gzipped |   Check | Compile | Match p50 | Match p99 | Matches/s |
| -----: | ----------: | -------: | -------: | ------: | ------: | --------: | --------: | --------: |
|  1,000 |          15 | 242.5 kB |  29.9 kB |  2.4 ms | 0.11 ms |   11.0 µs |   27.9 µs |    81,709 |
|  5,000 |          93 |  1.21 MB | 145.1 kB | 10.3 ms | 0.73 ms |   44.9 µs |  139.6 µs |    20,404 |
| 10,000 |         194 |  2.43 MB | 289.7 kB | 18.8 ms |  1.2 ms |   86.3 µs |  234.8 µs |    10,997 |

Match time by kind of request, p50 / p99:

|  Rules |               Miss |              Exact |              Query |              Regex |
| -----: | -----------------: | -----------------: | -----------------: | -----------------: |
|  1,000 |  11.3 µs / 28.8 µs |  8.93 µs / 19.2 µs |  16.2 µs / 33.1 µs |  12.2 µs / 25.2 µs |
|  5,000 | 49.6 µs / 150.0 µs |  27.9 µs / 85.7 µs | 37.1 µs / 113.0 µs | 35.8 µs / 142.7 µs |
| 10,000 | 96.5 µs / 244.1 µs | 49.7 µs / 130.0 µs | 64.5 µs / 169.4 µs | 63.7 µs / 178.0 µs |

In short, for 5,000 rules: the site downloads about 145 kB, takes it in within about 11 ms once
per change, and adds well under a tenth of a millisecond to a request (p99 0.14 ms). On an Apple
M4 Max the times were about half these. The sizes are the same on every machine.
