# WatDiv Experiment at large scales

The [WatDiv experiment](../watdiv/) at a scale beyond those of `experiments/watdiv`, with a subset of its engines.
The scale is `datasetScale` in `jbr-experiment.json.template`: 10000, which is about 1.1 billion triples (WatDiv 1000 has 110 million).

This experiment was created with [jbr](https://github.com/rubensworks/jbr.js).

## Engines

The disk-based engines of `experiments/watdiv`, without Blazegraph: `comunica-hdt`, `oxigraph`, `jena`, `virtuoso`, `graphdb` and `qlever`, with the same settings.

* The in-memory engines (`comunica-memory`, `oxigraph-memory` and `jena-memory`) are left out, as they cannot hold this dataset in their 100 GB: on WatDiv 1000, they used 9.6 GB, 30.7 GB and 41.4 GB.
* Blazegraph is left out, as it loaded WatDiv 1000 in 5.5 hours, the slowest by far.

Engines are added or removed in `jbr-combinations.json`, after which `npm run jbr -- generate-combinations` must be run, and the labels of the plot scripts in `package.json` updated.

## Requirements

On WatDiv 1000, the dataset was 15.7 GB as N-Triples, and the stores of the engines took 1.2 GB (`comunica-hdt`) to 20.2 GB (`oxigraph`) on disk.
At scale 10000, about ten times as much:

* Disk: about 160 GB for `generated/dataset.nt`, plus the store of the engine that runs, of up to about 200 GB (`oxigraph`). `virtuoso` also copies the dataset into its container before loading it.
* Time: loading took 28 minutes (`oxigraph`) to 1 hour 56 minutes (`virtuoso`) on WatDiv 1000, so at least 5 to 20 hours per engine here, and creating the HDT file with hdt-cpp took about 38 minutes, so at least 6 hours here. Queries that time out take 300 seconds each, for each of the 100 queries in the warm-up round and the 3 measured rounds.
* Memory: hdt-cpp's `rdf2hdt`, which `jbr prepare` uses to create the HDT file, keeps the dictionary in memory. On WatDiv 1000, it peaked at about 5 GB, so about 50 GB is expected here.

## Installation

Before this experiment can be used, its dependencies must be downloaded first:

```bash
$ npm install
```

## Usage

Generate the dataset and queries:

```bash
$ npm run jbr -- prepare
```

Run the experiment locally:

```bash
$ npm run jbr -- run
```

The `output/` directory will now contain all experiment results.
