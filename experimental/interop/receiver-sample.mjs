// Generate a public fixture for a commercial receiver without opening any user model.
// Run from the repository root after building the WASM package, using Node 24+.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { initSync, execute_command_json, load_example_bundle_json } from '../../web/src/wasm/piping_wasm.js';
import { roundTrip, compareReceived } from '../../web/src/import-audit-roundtrip.ts';

const out = process.argv[2];
if (!out) throw Error('Supply a new output directory.');
initSync({module:readFileSync(new URL('../../web/src/wasm/piping_wasm_bg.wasm',import.meta.url))});
const bundle = JSON.parse(load_example_bundle_json('pump-to-vessel')).data;
const { network } = bundle;
const files = new Map();
const json = data => JSON.stringify(data,null,2)+'\n';
files.set('project.json',json({network}));
for (const format of ['pcf','cii']) {
  const { content, audit } = roundTrip(network,format,execute_command_json);
  const name = 'two-pumps.'+format;
  const comparison = await compareReceived(network,new File([content],name),execute_command_json);
  assert.equal(comparison.nodePairs.length,17);
  assert.equal(comparison.edgePairs.length,17);
  assert.deepEqual(comparison.changes,audit.changes);
  assert.ok(!comparison.changes.some(c=>c.field==='Component type'));
  files.set(name,content);
  files.set(format+'-internal.json',json({fileSha256:comparison.fileSha256,...audit}));
}
files.set('README.txt',`Prueba de intercambio con un modelo público de dos bombas

Abrí project.json en Stabileo Piping. Conservá esta copia sin editar.
Importá two-pumps.pcf y two-pumps.cii por separado en las aplicaciones receptoras.
Registrá aplicación, versión, ejes, unidades, advertencias y opciones de importación.
Verificá en el receptor el sentido de las dos bombas, qué propiedades conservan,
el tipo de cada tramo, los apoyos, las cotas y las condiciones hidráulicas.
Los datos privados de Stabileo pueden sobrevivir como texto aun si el receptor
no reconoce las bombas. En CII revisá especialmente los elementos rígidos.
Exportá otra vez con nombres nuevos y guardá los informes de importación.

En Stabileo abrí Issues → Import review → Compare file… para cada devolución.
Si cambió el origen, alineá por un nodo y comprobá un segundo punto.
Revisá los tramos sin pareja, los cortes distintos y las diferencias de cargas.
Guardá Export all JSON por separado para cada archivo.

Los dos archivos *-internal.json registran el paso por el lector local.
Los 17 pares de nodos y 17 pares de tramos de esa referencia permiten detectar
cambios adicionales del receptor. No demuestran equivalencia de cálculo.
`);
files.set('SHA256SUMS',Array.from(files,([name,data])=>createHash('sha256').update(data).digest('hex')+'  '+name+'\n').join(''));
mkdirSync(out);
for (const [name,data] of files) writeFileSync(join(out,name),data,{flag:'wx'});
