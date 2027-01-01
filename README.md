# Comunica Centralized Experiments

This repo contains several experiments to compare the performance of Comunica when run in a centralized setting.

Please refer to the README within each `experiments/*` directory on how to run these experiments.
The results of each round of experiments are in `results/`, in a directory per month in which they ran, of which [`results/2026-11/`](results/2026-11/) is the latest.
These results are discussed on https://comunica.dev/performance/.

## Comunica-HDT

`comunica-hdt` runs Comunica's HDT engine ([`@comunica/query-sparql-hdt`](https://github.com/comunica/comunica/tree/next/minor/engines/query-sparql-hdt)), which reads HDT files with [hdt-js](https://github.com/rubensworks/hdt.js).
As this engine is not released yet, `Dockerfile-comunica-hdt` uses the `comunica/query-sparql-hdt:next` image of Comunica's `next/minor` branch, pinned by digest, while `comunica-memory` uses the `dev` image of `master`.
When its container starts, it creates the HDT file, its index and its counts file from the dataset's N-Triples with hdt-js (`hdt-js create --index`), and then starts the server on them.
The image has hdt-js 0.2.0, which both creates these files and answers the queries.
It creates them in one thread, as each engine's container gets one CPU, and with the server's memory limit, of which hdt-js uses half before it writes triples to temporary files.
So its ingestion time is that of creating these files plus opening them. `generateHdt` is off in these experiments, as the container creates the files.
If the HDT file is mounted already, it uses that file with its index and counts file instead.
The [`watdiv-scaling`](experiments/watdiv-scaling/) experiment does that for WatDiv with up to 11 billion triples,
where `jbr prepare` creates these files with hdt-js in 8 threads (`generateHdt`) from a dataset compressed with gzip.

## In-memory stores

Oxigraph and Jena are also run with an in-memory store, as the combinations `oxigraph-memory` and `jena-memory`, next to their default disk-based stores (`oxigraph` and the TDB2-based `jena`).

* `oxigraph-memory` runs the same server and flags without a storage location. It loads the dataset over HTTP after starting, and then adds a marker triple to the named graph `urn:jbr:ready`, which the readiness check polls. As the server uses `--union-default-graph`, a query pattern that matches any triple also matches this marker; none of the benchmark queries do.
* `jena-memory` runs Fuseki with an in-memory dataset loaded from the dataset file at startup. Its ingestion time includes the server startup.

The in-memory engines (`comunica-memory`, `oxigraph-memory` and `jena-memory`) can each use up to 100 GB of memory, so that they can hold the largest datasets:

| Engine | Setting |
|---|---|
| `comunica-memory` | `maxMemory` of the hook, which sets Node's `--max-old-space-size` (in MB) |
| `oxigraph-memory` | `memory_limit` of the Docker resource constraints, as Oxigraph has no limit of its own |
| `jena-memory` | `-Xmx` in `JVM_ARGS` of `jena-memory.sh`, with `-XX:+ExitOnOutOfMemoryError` so that Fuseki stops instead of never answering when the heap runs out |

The disk-based engines keep their own defaults, such as 4 GB for the TDB2-based `jena`.

## Ingestion time and store size

Each engine prints how long it takes to load the dataset, as `JBR_INGESTION_TIME_S <seconds>`, and how large the loaded dataset is, as `JBR_STORE_SIZE_BYTES <bytes> <memory|disk>`.
`node scripts/load-times.js experiments/<experiment>` collects both from the logs of a run into `plot_load_times.csv`, and plots them in `plot_load_times.svg` and `plot_load_times_store_size.svg`.

The store size is what the loaded dataset takes where the engine keeps it, so it is in memory for in-memory engines and on disk for the others. On disk, it is the space allocated to the engine's files rather than their apparent size, as several engines preallocate their files:

| Engine | Store size |
|---|---|
| `comunica-memory` | Used heap and external memory after loading minus before, both after garbage collection (`comunica-ingestion-timer.js`) |
| `oxigraph-memory` | Growth of the server's resident memory while loading |
| `jena-memory` | Live heap after loading minus that of a server with an empty dataset, both after a full garbage collection (`jcmd GC.class_histogram`) |
| `comunica-hdt` | HDT file, its index and its counts file, as created by hdt-js when the container starts |
| `oxigraph` | RocksDB directory, right after loading |
| `jena` | TDB2 database directory, whose files TDB2 preallocates sparsely in blocks of 8 MB |
| `blazegraph` | Journal file, which is preallocated with an initial extent of 200 MB, so small datasets take at least that |
| `virtuoso` | Pages in use in `virtuoso.db` after a checkpoint, as the file itself is preallocated |
| `graphdb` | Repository directory |
| `qlever` | Index files |

Memory and disk sizes are not directly comparable: on disk, engines can use compression and formats that are slower to read.

## Interactive report

Invoke the following to produce an interactive report of the results:

```bash
$ node scripts/report.js experiments
```

The report marks a query's results as invalid when their count differs from the count that most engines returned for that query, and leaves such templates out of the comparisons.
It also shows each engine's startup and ingestion time and store size, read from the same logs as `scripts/load-times.js` (see [Ingestion time and store size](#ingestion-time-and-store-size)).

To compare dataset scales, save the results of each scale before running the next one:

```bash
$ node scripts/report.js --save-data results/data-small.json experiments
# Change the scale in each experiment's jbr-experiment.json.template (datasetScale for WatDiv, productCount for BSBM, scale for LDBC SNB),
# then regenerate the combinations, the data and the results in each experiment directory:
#   npm run jbr -- generate-combinations && npm run jbr -- prepare -f && npm run jbr -- run
$ node scripts/report.js --save-data results/data-large.json experiments
$ node scripts/report.js --output results/report.html results/data-small.json results/data-large.json
```

To publish the results, export them as compact JSON without local paths:

```bash
$ node scripts/report.js --export results/results.json results/data-small.json results/data-large.json
```

The [Centralized performance](https://comunica.dev/performance/#centralized-performance) section of comunica.dev shows such a file, which is `public/performance-centralized/results.json` in the [website repository](https://github.com/comunica/website).
The export includes the number of triples of each run when its experiment directory still contains `generated/dataset.nt`.

An exported file can also be an input, of which later inputs replace the runs of the same experiment and scale.
So after rerunning one experiment, such as WatDiv, you can update published results with it:

```bash
$ node scripts/report.js --save-data results/data-watdiv.json experiments/watdiv
$ node scripts/report.js --export results/results.json results/2026-11/results.json results/data-watdiv.json
```

Runs read from an export keep their counts of invalid results, but not which queries they were.

## Query timeouts

All engines stop evaluating a query after 300 seconds, so that a timed-out query does not keep using the CPU while the next queries are measured.
This is needed because most engines keep evaluating a query after its client disconnects.

| Engine | Setting |
|---|---|
| Comunica | `queryTimeout` of the hook (this also applies to the preload query, so it must exceed the time needed to load the dataset) |
| Oxigraph | `--timeout-s` in `Dockerfile-oxigraph` and `Dockerfile-oxigraph-memory` |
| Jena | `--timeout` in `jena.sh` and `jena-memory.sh` |
| Blazegraph | `maxQueryTimeMillis` in its endpoint URL |
| GraphDB | the repository's `queryTimeout` in `graphdb.sh`, with `throwQueryEvaluationExceptionOnTimeout` so that it fails instead of returning partial results |
| QLever | `TIMEOUT` in the `Qleverfile` (otherwise QLever defaults to 30 seconds) |
| Virtuoso | none: its timeouts return partial results, but it does stop evaluating once the client disconnects |

Oxigraph JS and Quadstore evaluate queries in-process without timeout support.
