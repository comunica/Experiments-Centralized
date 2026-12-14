// Quadstore (on classic-level) behind a minimal SPARQL endpoint, with quadstore-comunica as query engine.
// Usage: node run.js <dataset.nt>
// - Loads the dataset before listening, so the experiment's readiness check passes only once loading is done.
// - Prints JBR_INGESTION_TIME_S and JBR_STORE_SIZE_BYTES (allocated size of the LevelDB directory) for scripts/load-times.js.
// - Stops evaluating a query after QUERY_TIMEOUT_S seconds (default 300) by destroying its result stream,
//   which also destroys the iterators it reads from.
// - quadstore-comunica bundles a Comunica build without result serializers, so results are serialized here:
//   SELECT and ASK as SPARQL JSON, or as SPARQL XML when the client accepts XML but not JSON
//   (as the BSBM test driver does), and CONSTRUCT and DESCRIBE as N-Triples.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import querystring from 'node:querystring';
import { Quadstore } from 'quadstore';
import { Engine } from 'quadstore-comunica';
import { ClassicLevel } from 'classic-level';
import { DataFactory } from 'rdf-data-factory';
import { StreamParser, Writer } from 'n3';

const STORE_PATH = '/webapp/store.db';
const QUERY_TIMEOUT_S = Number(process.env.QUERY_TIMEOUT_S ?? 300);
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';

// Bytes allocated on disk for all files under a directory (st_blocks is in 512-byte units).
// Files that LevelDB removes while this runs, such as logs replaced by a compaction, are skipped.
function allocatedBytes(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += allocatedBytes(entryPath);
    } else {
      total += (fs.statSync(entryPath, { throwIfNoEntry: false })?.blocks ?? 0) * 512;
    }
  }
  return total;
}

async function loadDataset(file) {
  fs.rmSync(STORE_PATH, { recursive: true, force: true });
  const ingestionStart = performance.now();
  const store = new Quadstore({ backend: new ClassicLevel(STORE_PATH), dataFactory: new DataFactory() });
  await store.open();
  const parser = fs.createReadStream(file, 'utf-8').pipe(new StreamParser({ format: 'application/n-triples' }));
  await store.putStream(parser, { batchSize: 10_000 });
  console.log(`JBR_INGESTION_TIME_S ${((performance.now() - ingestionStart) / 1000).toFixed(3)}`);
  console.log(`JBR_STORE_SIZE_BYTES ${allocatedBytes(STORE_PATH)} disk`);
  return store;
}

function termToJson(term) {
  switch (term.termType) {
    case 'NamedNode':
      return { type: 'uri', value: term.value };
    case 'BlankNode':
      return { type: 'bnode', value: term.value };
    case 'Literal': {
      const json = { type: 'literal', value: term.value };
      if (term.language) {
        json['xml:lang'] = term.language;
      } else if (term.datatype.value !== XSD_STRING && term.datatype.value !== RDF_LANG_STRING) {
        json.datatype = term.datatype.value;
      }
      return json;
    }
    default:
      return { type: 'literal', value: term.value };
  }
}

function escapeXml(value) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&apos;' })[char]);
}

function termToXml(term) {
  switch (term.termType) {
    case 'NamedNode':
      return `<uri>${escapeXml(term.value)}</uri>`;
    case 'BlankNode':
      return `<bnode>${escapeXml(term.value)}</bnode>`;
    default: {
      const { 'xml:lang': language, datatype } = termToJson(term);
      const attribute = language
        ? ` xml:lang="${escapeXml(language)}"`
        : datatype ? ` datatype="${escapeXml(datatype)}"` : '';
      return `<literal${attribute}>${escapeXml(term.value)}</literal>`;
    }
  }
}

// SPARQL JSON unless the client accepts SPARQL XML (or any XML) and not JSON.
function wantsXml(accept = '') {
  return !accept.includes('json') && accept.includes('xml');
}

const XML_HEAD = '<?xml version="1.0"?>\n<sparql xmlns="http://www.w3.org/2005/sparql-results#">';

// Writes the items of a result stream as they come, and resolves once the stream ends.
function writeStream(stream, res, writeItem) {
  return new Promise((resolve, reject) => {
    stream.on('data', writeItem);
    stream.on('error', reject);
    stream.on('end', resolve);
  });
}

async function handleQuery(engine, query, accept, res) {
  const xml = wantsXml(accept);
  const result = await engine.query(query);

  if (result.resultType === 'boolean') {
    const value = await result.execute();
    if (xml) {
      res.writeHead(200, { 'content-type': 'application/sparql-results+xml', 'Access-Control-Allow-Origin': '*' });
      res.end(`${XML_HEAD}<head/><boolean>${value}</boolean></sparql>\n`);
    } else {
      res.writeHead(200, { 'content-type': 'application/sparql-results+json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ head: {}, boolean: value }));
    }
    return;
  }
  if (result.resultType === 'void') {
    await result.execute();
    res.writeHead(204);
    res.end();
    return;
  }

  const stream = await result.execute();
  const timer = setTimeout(() => {
    console.log(`Query timed out after ${QUERY_TIMEOUT_S} seconds`);
    stream.destroy(new Error(`Query timed out after ${QUERY_TIMEOUT_S} seconds`));
    res.destroy();
  }, QUERY_TIMEOUT_S * 1000);
  res.on('close', () => {
    clearTimeout(timer);
    // Also stops evaluating when the client disconnects.
    stream.destroy();
  });

  if (result.resultType === 'bindings' && xml) {
    const variables = (await result.metadata()).variables.map(variable => variable.termType ? variable : variable.variable);
    res.writeHead(200, { 'content-type': 'application/sparql-results+xml', 'Access-Control-Allow-Origin': '*' });
    res.write(`${XML_HEAD}<head>${variables.map(variable => `<variable name="${escapeXml(variable.value)}"/>`).join('')}</head><results>`);
    await writeStream(stream, res, (bindings) => {
      let row = '\n<result>';
      for (const variable of variables) {
        const term = bindings.get(variable);
        if (term) {
          row += `<binding name="${escapeXml(variable.value)}">${termToXml(term)}</binding>`;
        }
      }
      res.write(`${row}</result>`);
    });
    res.end('\n</results></sparql>\n');
  } else if (result.resultType === 'bindings') {
    const variables = (await result.metadata()).variables.map(variable => variable.termType ? variable : variable.variable);
    res.writeHead(200, { 'content-type': 'application/sparql-results+json', 'Access-Control-Allow-Origin': '*' });
    res.write(`{"head":{"vars":${JSON.stringify(variables.map(variable => variable.value))}},"results":{"bindings":[`);
    let first = true;
    await writeStream(stream, res, (bindings) => {
      const json = {};
      for (const variable of variables) {
        const term = bindings.get(variable);
        if (term) {
          json[variable.value] = termToJson(term);
        }
      }
      res.write(`${first ? '' : ','}\n${JSON.stringify(json)}`);
      first = false;
    });
    res.end('\n]}}\n');
  } else {
    const writer = new Writer({ format: 'N-Triples' });
    res.writeHead(200, { 'content-type': 'application/n-triples', 'Access-Control-Allow-Origin': '*' });
    await writeStream(stream, res, quad => res.write(writer.quadToString(quad.subject, quad.predicate, quad.object)));
    res.end();
  }
}

function parseBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('error', reject);
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      const contentType = request.headers['content-type'] ?? '';
      if (contentType.includes('application/sparql-query')) {
        return resolve(body);
      }
      if (contentType.includes('application/x-www-form-urlencoded')) {
        return resolve(querystring.parse(body).query);
      }
      resolve(undefined);
    });
  });
}

const store = await loadDataset(process.argv[2]);
const engine = new Engine(store);

http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url ?? '/', 'http://localhost');
    let query = requestUrl.searchParams.get('query');
    if (!query && req.method === 'POST') {
      query = await parseBody(req);
    }
    if (!query) {
      res.writeHead(200, { 'content-type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
      res.end('OK');
      return;
    }
    await handleQuery(engine, query, req.headers.accept, res);
  } catch (error) {
    if (res.destroyed) {
      return;
    }
    console.error(`Error while evaluating query: ${error.message}`);
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(`${error.message}\n`);
    } else {
      res.destroy();
    }
  }
}).listen(3000);
