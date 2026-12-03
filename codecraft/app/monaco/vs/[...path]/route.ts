import fs from 'fs';
import path from 'path';
import { NextResponse } from 'next/server';

/**
 * Serves the editor's AMD bundle (node_modules/monaco-editor/min/vs) from this app, so the code
 * editor works offline and does not depend on the jsdelivr CDN being reachable.
 */
const ROOT = path.join(process.cwd(), 'node_modules', 'monaco-editor', 'min', 'vs');
const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
};

export async function GET(_req: Request, { params }: { params: { path: string[] } }) {
  const file = path.normalize(path.join(ROOT, ...params.path));
  if (!file.startsWith(ROOT + path.sep) || !TYPES[path.extname(file)]) {
    return new NextResponse('Not found', { status: 404 });
  }
  try {
    const body = await fs.promises.readFile(file);
    return new NextResponse(body, {
      headers: { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'public, max-age=86400' },
    });
  } catch {
    return new NextResponse('Not found', { status: 404 });
  }
}
