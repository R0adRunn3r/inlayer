import { spawn } from 'node:child_process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { checkProject, findBambu, openInBambu } from './bambu.js';

const SITE = path.join(import.meta.dirname, '..', 'public');
const OUTPUT = path.join(import.meta.dirname, '..', 'output');
const PORT = Number(process.env.PORT ?? 4177);
const ADDRESS = `http://localhost:${PORT}`;
const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readBody(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'File too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function outputFile(name) {
  const file = path.join(OUTPUT, path.basename(String(name)));
  if (path.extname(file) !== '.3mf') throw new HttpError(400, 'Not a .3mf file');
  return file;
}

const exists = (file) =>
  access(file).then(
    () => true,
    () => false,
  );

async function save(name, data) {
  const base =
    path
      .basename(name, '.3mf')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .slice(0, 100) || 'project';
  let file = `${base}.3mf`;
  for (let i = 2; await exists(path.join(OUTPUT, file)); i++) file = `${base} (${i}).3mf`;
  await mkdir(OUTPUT, { recursive: true });
  await writeFile(path.join(OUTPUT, file), data, { flag: 'wx' });
  return { file };
}

async function handleApi(request, url) {
  if (request.method === 'GET' && url.pathname === '/api/status') return { bambu: Boolean(findBambu()) };
  // Browsers let other sites send a plain POST here, but not one with a custom header.
  if (request.method !== 'POST' || request.headers['x-inlayer'] !== '1') throw new HttpError(403, 'Not allowed');
  if (url.pathname === '/api/save') return save(url.searchParams.get('name') ?? '', await readBody(request, 2 ** 30));
  const { file, check } = JSON.parse(await readBody(request, 1e5));
  if (url.pathname === '/api/check') return checkProject(outputFile(file), check);
  if (url.pathname === '/api/open') {
    openInBambu(outputFile(file));
    return {};
  }
  throw new HttpError(404, 'Not found');
}

async function serveFile(url) {
  const name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname);
  const file = path.join(SITE, name);
  if (!file.startsWith(SITE + path.sep)) throw new HttpError(403, 'Not allowed');
  try {
    return { data: await readFile(file), type: TYPES[path.extname(file)] ?? 'application/octet-stream' };
  } catch {
    throw new HttpError(404, 'Not found');
  }
}

const server = http.createServer(async (request, response) => {
  const reply = (status, type, data) =>
    response.writeHead(status, { 'content-type': type, 'cache-control': 'no-cache' }).end(data);
  try {
    const url = new URL(request.url, ADDRESS);
    // Rejects requests sent through a domain that points to this computer.
    const host = request.headers.host?.replace(/:\d+$/, '');
    if (host !== 'localhost' && host !== '127.0.0.1') throw new HttpError(403, 'Not allowed');
    if (url.pathname.startsWith('/api/')) {
      reply(200, TYPES['.json'], JSON.stringify(await handleApi(request, url)));
    } else {
      const { data, type } = await serveFile(url);
      reply(200, type, data);
    }
  } catch (error) {
    reply(error.status ?? 500, TYPES['.json'], JSON.stringify({ error: error.message }));
  }
});

function openBrowser() {
  if (!process.argv.includes('--open')) return;
  const [command, ...args] = {
    win32: ['cmd', '/c', 'start', '', ADDRESS],
    darwin: ['open', ADDRESS],
  }[process.platform] ?? ['xdg-open', ADDRESS];
  spawn(command, args, { stdio: 'ignore', windowsHide: true }).on('error', () => {});
}

server.on('error', (error) => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.log(`Port ${PORT} is already in use: Inlayer may be running at ${ADDRESS}`);
  openBrowser();
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Inlayer is running at ${ADDRESS}`);
  console.log(`Bambu Studio: ${findBambu() ?? 'not found, projects can still be downloaded'}`);
  openBrowser();
});
