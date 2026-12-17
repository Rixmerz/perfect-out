import { describe, expect, it } from 'vitest';

import { describesPath, findEvidence, indexDocument, parseFieldPath, readDates, readNumber } from '../src/evidence.js';
import type { EvidenceKind } from '../src/index.js';

/** Un renglón por línea y dos espacios entre celdas. */
const documentOf = (...pages: string[]) =>
  indexDocument(
    pages.map((text, page) => ({
      number: page + 1,
      lines: text.split('\n').map((line, row) =>
        line.split('  ').map((cell, column) => ({
          text: cell,
          bbox: [column * 100, row * 10, column * 100 + 90, row * 10 + 8] as [number, number, number, number],
        }))
      ),
    }))
  );

const search = (text: string, as: EvidenceKind, value: unknown, dateOrder?: 'dmy' | 'mdy') =>
  findEvidence({ v: value }, { fields: [{ path: 'v', as }], ...(dateOrder && { dateOrder }) }, documentOf(text))[0];
const found = (...args: Parameters<typeof search>) => search(...args)?.found;

describe('fechas', () => {
  it.each([
    '06/11/2028', '6-11-28', '06.11.2028', '2028-11-06', '2028/11/06', '06NOV28', '06 NOV 2028', '06-nov-2028',
    '6 de noviembre de 2028', '6 de noviembre del 2028', 'Nov. 6, 2028', 'November 6th, 2028', '6th of November 2028',
    'del 6 al 30 de noviembre de 2028', 'del 1 al 6 de noviembre de 2028', 'November 6 until December 31, 2028',
    'Desde:06/11/2028.', '6/11/2028', '06 / 11 / 2028', '06-11-2028', '06 noviembre 2028', '6 DE NOVIEMBRE DE 2028',
    'lunes 6 de Noviembre, 2028', '6-Nov-28', '06.nov.2028', 'NOVEMBER 6 2028', '6º de noviembre de 2028',
    '06/11/2028 23:59', '(06/11/2028)', '06/11/2028-30/11/2028',
  ])('encuentra 2028-11-06 en «%s»', (text) => {
    expect(found(text, 'date', '2028-11-06')).toBe(true);
    expect(found(text, 'date', '2028-11-06T00:00:00Z')).toBe(true);
    expect(found(text, 'date', '2028-11-07')).toBe(false);
    expect(found(text, 'date', '2027-11-06')).toBe(false);
    expect(found(text, 'date', '2028-06-11')).toBe(false);
  });

  it('lee los dos extremos de un rango sin espacios', () => {
    for (const text of ['06/11/2028-30/12/2028', '06NOV28-30DEC28', '2028-11-06/2028-12-30', '06.11.28–30.12.28']) {
      expect([text, found(text, 'date', '2028-11-06'), found(text, 'date', '2028-12-30')]).toEqual([text, true, true]);
    }
  });

  it('respeta el orden de día y mes', () => {
    expect(found('06/11/2028', 'date', '2028-06-11', 'mdy')).toBe(true);
    expect(found('06/11/2028', 'date', '2028-11-06', 'mdy')).toBe(false);
    expect(found('06/25/2028', 'date', '2028-06-25')).toBe(true);
  });

  it('no inventa fechas dentro de otros números', () => {
    expect(readDates('106/11/20281 1.06.11.2028 99/99/2028 17 maya 2028')).toEqual([]);
    expect(found('06/11/2028', 'date', 'pronto')).toBe(false);
    expect(found('Desde 02FEB28, 2028', 'date', '2028-02-28')).toBe(false);
    expect(found('2 de feb. de 28, 2028', 'date', '2028-02-28')).toBe(false);
  });
});

describe('montos y porcentajes', () => {
  it('lee separadores de miles y decimales', () => {
    expect(readNumber('1.063.424')).toEqual([1063424]);
    expect(readNumber('1,234.50')).toEqual([1234.5]);
    expect(readNumber('1.234')).toEqual([1234, 1.234]);
    expect(readNumber("1'234'567")).toEqual([1234567]);
    expect(readNumber('8,16')).toEqual([8.16]);
  });

  it.each(['$1.063.424', 'S1.063.424', 'CLP 1,063,424', 'USD1063424.00', '1 063 424', 'Total:1.063.424.'])(
    'encuentra 1063424 en «%s»',
    (text) => {
      expect(found(text, 'amount', 1063424)).toBe(true);
      expect(found(text, 'amount', '1063424')).toBe(true);
      expect(found(text, 'amount', '$1.063.424')).toBe(true);
      expect(found(text, 'amount', 1063425)).toBe(false);
      expect(found(text, 'amount', 63424)).toBe(false);
      expect(found(text, 'amount', 424)).toBe(false);
    }
  );

  it.each([
    ['1234.5', ['1.234,50', '1,234.50', '1 234,5', "1'234.50", '$1234,5', 'R$ 1.234,50', 'UF 1.234,5', '1234.500 CLP', '(1.234,50)']],
    ['1234567.89', ['1.234.567,89', '1,234,567.89', '1 234 567,89', '1234567.89']],
    ['1000000', ['1.000.000', '1,000,000.00', '$ 1.000.000.-', '1000000', 'USD 1,000,000']],
    ['0.5', ['0,5', '0.50']],
    ['7', ['7', '07', '7,00', 'Total: 7']],
  ])('lee %s escrito de varias formas', (value, forms) => {
    for (const text of forms) {
      expect([text, found(text, 'amount', Number(value))]).toEqual([text, true]);
      expect([text, found(text, 'amount', Number(value) + 1)]).toEqual([text, false]);
      expect([text, found(text, 'amount', Number(value) * 10)]).toEqual([text, false]);
    }
  });

  it.each([
    [8.16, ['8,16%', '8.16 %', '8,160%', '08,16%', '8,16 por ciento', '8.16 percent', '(8,16%)']],
    [10, ['10%', '10,0%', '10.00 %', 'hasta 10%.']],
    [0.5, ['0,5%', '0.50%']],
  ])('lee %s%% escrito de varias formas', (value, forms) => {
    for (const text of forms) {
      expect([text, found(text, 'percent', value)]).toEqual([text, true]);
      expect([text, found(text, 'percent', value * 10)]).toEqual([text, false]);
    }
  });

  it('no confunde montos, porcentajes ni códigos', () => {
    expect(found('Comisión 8,16%', 'percent', 8.16)).toBe(true);
    expect(found('Comisión 8.16 %', 'percent', '8,16%')).toBe(true);
    expect(found('Comisión 7 por ciento', 'percent', 7)).toBe(true);
    expect(found('Comisión 8,16%', 'percent', 8)).toBe(false);
    expect(found('Comisión 8,16%', 'percent', 16)).toBe(false);
    expect(found('Comisión 8,16%', 'amount', 8.16)).toBe(false);
    expect(found('7 vuelos, comisión 8%', 'percent', 7)).toBe(false);
    expect(found('SCL26007', 'amount', 26007)).toBe(false);
    for (const date of ['06/11/2028', '6-11-28', '6 de noviembre de 2028', 'Nov 6, 2028']) {
      for (const part of [6, 11, 28, 2028]) expect(found(date, 'amount', part)).toBe(false);
    }
  });

  it('acepta el % puesto solo en el encabezado de la tabla', () => {
    const table = 'Ruta  Comisión (%)\nLima 12  8,5';
    expect(found(table, 'percent', 8.5)).toBe(true);
    expect(found(table, 'percent', 12)).toBe(false);
    expect(found('Ruta  Comisión\nLima  8,5', 'percent', 8.5)).toBe(false);
  });
});

describe('textos', () => {
  it('ignora mayúsculas, tildes, puntuación y espacios', () => {
    expect(found('BOGOTÁ – CANCÚN', 'text', 'Bogotá-Cancún')).toBe(true);
    expect(found('Clases:  J, B,D', 'text', 'J B D')).toBe(true);
    expect(found('Aerolínea Ficticia\nÑandú S.A.', 'text', 'aerolinea ficticia nandu')).toBe(true);
  });

  it('une una celda partida en renglones, con otras celdas entre medio', () => {
    const table = 'Ruta  Comisión\nSão Paulo –  10,21  $8.952.439\nConcepción\nRío de  9%\nJaneiro –\nLima';
    expect(found(table, 'text', 'São Paulo – Concepción')).toBe(true);
    expect(found(table, 'text', 'Río de Janeiro – Lima')).toBe(true);
    const { bbox, text } = search(table, 'text', 'São Paulo – Concepción')!;
    expect([bbox, text]).toEqual([[0, 10, 90, 28], 'São Paulo – Concepción']);
    expect(found(table, 'text', 'Paulo Concepción')).toBe(true);
    expect(found(table, 'text', 'o Paulo – Concepción')).toBe(false);
    expect(found(table, 'text', 'São Paulo – Concepción Sur')).toBe(false);
    expect(found('São Paulo –\nRuta  Concepción', 'text', 'São Paulo – Concepción')).toBe(false);
  });

  it('no acepta un trozo de otra palabra', () => {
    expect(found('Cuba y Limache', 'text', 'ba')).toBe(false);
    expect(found('Cuba y Limache', 'text', 'Lima')).toBe(false);
    expect(found('Limache, Lima', 'text', 'Lima')).toBe(true);
    expect(found('Lima', 'text', '—')).toBe(false);
  });
});

describe('rutas', () => {
  it('recorre listas y dice la ruta, la página y la posición de cada dato', () => {
    const output = { firma: '2028-05-17', filas: [{ ruta: 'Lima', monto: 5000 }, { ruta: 'Quito', monto: 9 }] };
    const fields = [
      { path: 'firma', as: 'date' as const },
      { path: 'filas[].ruta', as: 'text' as const },
      { path: 'filas[].monto', as: 'amount' as const },
    ];
    expect(findEvidence(output, { fields }, documentOf('Firma: 17MAY28', 'Ruta  Monto\nLima  $5.000'))).toEqual([
      { path: 'firma', as: 'date', value: '2028-05-17', found: true, page: 1, bbox: [45, 0, 90, 8], text: '17MAY28' },
      { path: 'filas[0].ruta', as: 'text', value: 'Lima', found: true, page: 2, bbox: [0, 10, 90, 18], text: 'Lima' },
      { path: 'filas[1].ruta', as: 'text', value: 'Quito', found: false },
      { path: 'filas[0].monto', as: 'amount', value: 5000, found: true, page: 2, bbox: [115, 10, 190, 18], text: '5.000' },
      { path: 'filas[1].monto', as: 'amount', value: 9, found: false },
    ]);
  });

  const rows = (output: object[], text: string, ...more: string[]) =>
    findEvidence(
      { filas: output },
      { fields: ['pct', 'desde', 'hasta'].map((key) => ({ path: `filas[].${key}`, as: key === 'pct' ? 'percent' : 'date' })) },
      documentOf(text, ...more)
    );
  const places = (evidence: ReturnType<typeof rows>) =>
    Object.fromEntries(evidence.map(({ path, page, bbox }) => [path, bbox && [page, bbox[0] / 100, bbox[1] / 10]]));

  it('con un valor repetido, apunta al que está en la fila de los demás datos', () => {
    const table = '8%  01/02/2028  05/06/2028\n8%  03/02/2028  05/06/2028\n8%  04/02/2028  04/02/2028';
    const output = [
      { pct: 8, desde: '2028-02-01', hasta: '2028-06-05' },
      { pct: 8, desde: '2028-02-03', hasta: '2028-06-05' },
      { pct: 8, desde: '2028-02-04', hasta: '2028-02-04' },
    ];
    expect(places(rows(output, table))).toEqual({
      'filas[0].pct': [1, 0, 0], 'filas[0].desde': [1, 1, 0], 'filas[0].hasta': [1, 2, 0],
      'filas[1].pct': [1, 0, 1], 'filas[1].desde': [1, 1, 1], 'filas[1].hasta': [1, 2, 1],
      'filas[2].pct': [1, 0, 2], 'filas[2].desde': [1, 1, 2], 'filas[2].hasta': [1, 2, 2],
    });
  });

  it('elige la página donde están los demás datos y marca lo que falta', () => {
    const evidence = rows([{ pct: 8, desde: '2028-02-03', hasta: '2028-12-31' }], 'Resumen: 8%', 'x\n8%  03/02/2028');
    expect(places(evidence)).toEqual({
      'filas[0].pct': [2, 0, 1], 'filas[0].desde': [2, 1, 1], 'filas[0].hasta': undefined,
    });
    const missing = evidence.find(({ path }) => path.endsWith('hasta'));
    expect(missing).toEqual({ path: 'filas[0].hasta', as: 'date', value: '2028-12-31', found: false });
  });

  it('la posición cubre el dato, no el renglón entero', () => {
    const { bbox } = search('0123456789 8,5% y sigue hasta el final...', 'percent', 8.5)!;
    expect(bbox![0]).toBeCloseTo((90 * 11) / 41);
    expect(bbox![2]).toBeCloseTo((90 * 15) / 41);
  });

  it('no busca lo que el modelo dejó vacío', () => {
    expect(search('x', 'text', null)).toBeUndefined();
    expect(search('x', 'text', '')).toBeUndefined();
    expect(() => search('x', 'text', { a: 1 })).toThrow('"v" no es texto ni número');
  });

  it('entiende las rutas y las compara con el esquema', () => {
    expect(parseFieldPath('a.b[].c[][]')).toEqual(['a', 'b', null, 'c', null, null]);
    expect(parseFieldPath('[].a')).toEqual([null, 'a']);
    for (const bad of ['', 'a..b', 'a[0]', 'a.[]', undefined]) expect(parseFieldPath(bad)).toBeNull();
    const row = { type: 'object', properties: { monto: {} } };
    const schema = { type: 'object', properties: { filas: { type: 'array', items: row }, otro: { $ref: '#/x' } } };
    expect(describesPath(schema, ['filas', null, 'monto'])).toBe(true);
    expect(describesPath(schema, ['filas', null, 'mont'])).toBe(false);
    expect(describesPath(schema, ['filas', 'monto'])).toBe(false);
    expect(describesPath(schema, ['otro', 'a'])).toBe(true);
  });
});
