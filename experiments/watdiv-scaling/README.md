# WatDiv Scaling Experiment

This experiment was created with [jbr](https://github.com/rubensworks/jbr.js).

It measures how Comunica-HDT scales with the size of the dataset, with WatDiv at scales 10000, 40000 and 100000, which have about 1.1, 4.4 and 11 billion triples.
Scale 40000 is just past 2<sup>32</sup> (4.29 billion) triples, and scale 10000 is also in the `watdiv` experiment.

It differs from the `watdiv` experiment in the following ways:

* It only runs Comunica-HDT, with the same image, configuration, query timeout (300 seconds), CPU limit (one CPU) and memory limit (8 GB).
* Each scale is a combination with its own `generated/` directory.
* The dataset is written compressed with gzip, as `dataset.nt.gz` (`compressDataset`), which takes about 19 times less space.
* `jbr prepare` creates the HDT file, its index and its counts file from it with hdt-js (`generateHdt`), in 8 threads (`hdtThreads`) and with a memory budget of 32 GB (`hdtMemoryBudget`).
  The container of Comunica gets these files, and does not create them itself in one thread, which would take too long at these scales.
  How long each step took is written at the end of `output/logs/watdiv-hdt.txt` and `output/logs/watdiv-hdt-index.txt` of each combination,
  and `npm run plot-load` adds it to the time that Comunica takes to open the files.

The queries are generated in the same way: 5 per template, with recurrence factor 1, which are run 3 times after a warm-up round.

## Requirements

* [Node.js](https://nodejs.org/en/)
* Docker
* jbr 6.12.0 or later, which has `compressDataset`, `hdtThreads` and `hdtMemoryBudget`
* Disk space and memory per scale, roughly estimated from scale 100:

| Scale | Triples | `dataset.nt.gz` | HDT file, index and counts file | Peak disk use while preparing | Peak memory of WatDiv |
|---|---|---|---|---|---|
| 10000 | 1.1 billion | 8 GB | 11 GB | 30 GB | 5 GB |
| 40000 | 4.4 billion | 33 GB | 44 GB | 120 GB | 19 GB |
| 100000 | 11 billion | 81 GB | 110 GB | 300 GB | 48 GB |

The peak disk use includes the temporary files of hdt-js, which take about twice the size of the HDT file when it merges them.
At scale 100, hdt-js used its memory budget plus about 150 MB per thread.

At scale 100, generating the dataset and queries takes 25 seconds, and creating the HDT file takes 7 seconds with 4 threads, so these take hours at scale 100000.

## Installation

Before this experiment can be used, its dependencies must be downloaded first:

```bash
$ npm install
```

## Usage

As the combinations take a lot of disk space, they can be prepared and run one at a time, such as for scale 40000:

```bash
$ npm run jbr -- prepare -c 1
$ npm run jbr -- run -c 1
```

The `combinations/combination_<id>/output/` directory will now contain the results of that combination.
After that, its `generated/` directory can be emptied if disk space is needed for the next combination.

Without `-c`, all combinations are prepared or run.

`npm run jbr` gives jbr a heap of 32 GB, as the large results of queries such as those of template C3 did not fit in 8 GB at scale 10000.
