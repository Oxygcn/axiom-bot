// Построчное чтение больших файлов (записи recon бывают > 512 МБ — readFileSync такие не читает)
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
export async function* readLines(file: string): AsyncGenerator<string> {
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 20 }), crlfDelay: Infinity });
  for await (const l of rl) if (l) yield l;
}
