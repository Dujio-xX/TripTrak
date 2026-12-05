// Copies the PDF libraries into www/lib so the app works offline.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const out = path.join(root, 'www', 'lib');
fs.mkdirSync(out, { recursive: true });
[
  ['jspdf/dist/jspdf.umd.min.js', 'jspdf.umd.min.js'],
  ['jspdf-autotable/dist/jspdf.plugin.autotable.min.js', 'jspdf.plugin.autotable.min.js'],
].forEach(([src, dst]) => fs.copyFileSync(path.join(root, 'node_modules', src), path.join(out, dst)));
console.log('PDF libraries copied to www/lib');
