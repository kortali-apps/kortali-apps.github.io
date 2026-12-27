// CSV export with Excel-friendly UTF-8 BOM and protection against spreadsheet
// formula injection (cells starting with = + - @ tab or carriage return).

const DANGEROUS = /^[=+\-@\t\r]/;
// Where the list separator is ";", a spreadsheet opens a new cell after ";", a tab or a line break inside our quoted cell.
const DANGEROUS_INSIDE = /([;\t\r\n][\s"']*)([=+\-@])/g;

export function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  s = s.replace(/(\n *)- /g, '$1• '); // list bullets stay readable and are no formula
  s = s.replace(DANGEROUS_INSIDE, "$1'$2");
  if (DANGEROUS.test(s)) s = "'" + s;
  if (/[",\n\r;]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function toCsv(rows, columns) {
  const lines = [columns.map((c) => csvCell(c.label)).join(',')];
  for (const row of rows) {
    lines.push(columns.map((c) => csvCell(c.get ? c.get(row) : row[c.key])).join(','));
  }
  return '﻿' + lines.join('\r\n') + '\r\n';
}
