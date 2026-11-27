import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMediaServices } from '../lib/media/runtime.mjs';
import { catalogScope, photoIndex, sourceUrl, sha256, MEDIA_PIPELINE_VERSION, MediaError } from '../lib/media/policy.mjs';
import { downloadCatalogPhoto } from '../lib/media/download.mjs';
import { transformCatalogPhoto } from '../lib/media/transform.mjs';

export function catalogImagePlan(input, photo) {
  const scope = catalogScope(input), index = photoIndex(input.photoIndex), url = sourceUrl(photo.url).href;
  return { policy: 'catalog-media-readonly-plan-v1', pipeline: MEDIA_PIPELINE_VERSION, scope, photoIndex: index, sourceSHA256: sha256(url), sourceUrl: url,
    originalsPreserved: true, variants: [{ name: 'thumbnail', maximumDimension: 800, format: 'jpeg', quality: 82 }, { name: 'gallery', maximumDimension: 1600, format: 'jpeg', quality: 82 }],
    databaseWrites: 0, storageWrites: 0, preparedAt: new Date().toISOString() };
}

async function cli() {
  const args = process.argv.slice(2), mode = args.shift();
  if (!['--dry-run', '--probe'].includes(mode)) throw new Error('Usar --dry-run|--probe --property ID [--unit ID] --photo INDEX --output DIRECTORIO. No hay modo de escritura masiva.');
  const options = {};
  while (args.length) { const name = args.shift(), value = args.shift(); if (!['--property', '--unit', '--photo', '--output'].includes(name) || value === undefined) throw new Error('Argumentos de fotos no válidos.'); options[name.slice(2)] = value; }
  const input = { propertyId: options.property, ...(options.unit ? { unitId: options.unit } : {}), photoIndex: /^\d+$/u.test(options.photo || '') ? Number(options.photo) : NaN };
  catalogScope(input); photoIndex(input.photoIndex);
  if (!options.output) throw new Error('Indicá un directorio de salida nuevo para el informe local.');
  const directory = path.resolve(options.output); await fs.mkdir(directory, { recursive: false });
  const services = await loadMediaServices();
  if (services.uids.size !== 1) throw new Error('El runner acotado necesita una única cuenta de operador configurada.');
  const owner = [...services.uids][0], listed = await services.media.list(input, owner), photo = listed.photos.find(row => row.photoIndex === input.photoIndex);
  if (!photo?.eligible) throw new Error('La foto elegida no es una fuente del catálogo admitida.');
  const plan = catalogImagePlan(input, photo);
  await fs.writeFile(path.join(directory, 'plan.json'), JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' });
  if (mode === '--probe') {
    // Read access is checked first. The probe never uploads or associates images.
    const storage = await services.storage.check(), downloaded = await downloadCatalogPhoto(plan.sourceUrl), transformed = await transformCatalogPhoto(downloaded.buffer);
    const variants = {};
    for (const name of ['original', 'thumbnail', 'gallery']) {
      const { buffer, ...metadata } = transformed[name]; await fs.writeFile(path.join(directory, `${name}.${metadata.extension}`), buffer, { flag: 'wx' }); variants[name] = metadata;
    }
    await fs.writeFile(path.join(directory, 'probe.json'), JSON.stringify({ readOnly: true, databaseWrites: 0, storageWrites: 0, storage, contentHash: transformed.contentHash, variants }, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(JSON.stringify({ mode, directory, databaseWrites: 0, storageWrites: 0, sourceSHA256: plan.sourceSHA256 }));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) cli().catch(error => { console.error(JSON.stringify({ failed: true, error: error instanceof MediaError ? error.message : 'No se completó el runner: revisá argumentos, configuración de Studio y acceso de lectura a Storage.', databaseWrites: 0, storageWrites: 0 })); process.exitCode = 1; });
