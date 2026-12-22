# perfect-out

Motor de rutinas LLM por pasos. Las rutinas (prompts, esquemas de salida, modelo y orden) viven en
MongoDB; la API key y las funciones viven en tu código.

## Instalación

```sh
pnpm add perfect-out
pnpm add lightocr   # solo para verificar datos contra el documento
```

Node.js 22 o superior (22.12 con `lightocr`). Probado con MongoDB 8.2. Para trabajar en el repositorio,
`pnpm build` genera `dist/`.

## Uso

```ts
const engine = await createEngine({
  db: client.db('mi_app'),
  providers: { gemini: gemini({ apiKey: process.env.GEMINI_API_KEY! }) },
  handlers: { armar: (ctx, params) => ({ total: ctx.steps.extraer }) },
  checks: { completo: (salida, ctx) => (salida.filas.length ? [] : ['Faltan filas']) },
});

const { version } = await engine.routines.save({ name: 'facturas', steps: [/* … */] });
await engine.routines.publish('facturas', version);
const { output, usage } = await engine.run('facturas', {
  pdf: { mimeType: 'application/pdf', data: bytes },
});
```

## Pasos

Corren en orden. Cada uno ve `input`, las salidas anteriores (`steps.<id>`) y sus problemas
(`issues.<id>`).

- **`llm`**: `provider`, `model`, `system`, `prompt`, `outputSchema` (JSON Schema), `files`,
  `options`, `check`, `maxAttempts` (2) y `onIssues` (`fail` o `continue`).
- **`code`**: llama a un `handler` registrado, con `params` desde la base.
- **`when`** (ambos): `{ path, equals?, not? }`. Un paso omitido deja `null`.

- **`forEach`** (ambos): `{ list, concurrency?, onError? }`. Corre el paso una vez por elemento de
  `list`, con hasta `concurrency` a la vez (4), y deja una lista en el mismo orden. El paso ve
  `{{item}}` e `{{index}}`, también en `files`. Si un elemento falla, falla el paso; con
  `onError: 'continue'` queda `null` en su lugar. El detalle por elemento queda en `items`.

```ts
{ id: 'datos', type: 'llm', forEach: { list: 'input.documentos', concurrency: 3 },
  files: ['item'], prompt: 'Extrae los datos del documento {{index}}', /* … */ }
```

Si la salida no cumple el esquema o `check` devuelve problemas, se repite la llamada con esos
problemas en el prompt. Se conserva el intento con menos problemas.

## Pedir otra salida en la llamada

El `outputSchema` guardado es el valor por defecto. `run` acepta otro para esa ejecución:

```ts
const { output } = await engine.run<{ total: number }>('facturas', { pdf }, {
  output: {
    schema: { type: 'object', required: ['total'], properties: { total: { type: 'number' } } },
    verify: [{ path: 'total', as: 'amount' }], // opcional
  },
});
```

Se aplica al paso que da el resultado de la rutina; si ese paso es de código, hay que indicar el paso
`llm` con `step`. Se valida igual que al guardar, la rutina en Mongo no cambia y lo pedido queda en
`po_runs`, en `requested`. Si el paso verifica datos que el esquema nuevo no tiene, hay que pasar `verify`.

## Topes de gasto

`limits` en la rutina, o en la llamada para cambiarlo en esa ejecución. Suman todos los pasos; sin
`limits` no hay tope:

```ts
await engine.routines.save({ name: 'facturas', limits: { maxCalls: 10, maxTokens: 50_000 }, steps });
await engine.run('facturas', { pdf }, { limits: { maxCalls: 3 } });
```

Al llegar a un tope no se llama más al modelo. Si ya hay una salida válida, la ejecución termina con
ella y lo que faltó confirmar queda en `review`. Si no la hay, falla con un `RunError`. En ambos casos
`limitReached` dice qué tope fue y cuánto se usó, también en `po_runs`.

`maxCalls` es exacto. `maxTokens` se revisa antes de cada llamada, porque sus tokens se conocen al
terminar: el total puede pasarse por lo que usen las que ya estaban en curso. Los reintentos por red
caída o HTTP 429 y 5xx que hace el proveedor no cuentan como llamadas.

## Verificar contra el documento

Un paso `llm` puede pedir que sus datos se busquen en el documento, leído con
[`lightocr`](https://github.com/Rixmerz/lightocr). Se define en la rutina, así que se cambia desde Mongo:

```ts
const engine = await createEngine({ db, providers, reader: createReader() });

{
  id: 'datos', type: 'llm', files: ['input.pdf'], /* … */
  verify: {
    fields: [
      { path: 'firma', as: 'date' },
      { path: 'filas[].monto', as: 'amount' },
      { path: 'filas[].comision', as: 'percent' },
      { path: 'filas[].ruta', as: 'text' },
    ],
  },
}
```

- **`as`**: `date` (salida ISO, escrita de cualquier forma en el documento), `amount`, `percent` o
  `text`.
- **`file`**: ruta del documento; por defecto, el primero de `files`.
- **`dateOrder`**: `dmy` (por defecto) o `mdy`, para fechas escritas solo con números.

El resultado queda en la traza del paso, en `evidence`: un elemento por dato, con `found` y, si se
encontró, `page` (desde 1), `bbox` (`[x0, y0, x1, y1]`) y el texto original. Si el valor se repite, se
elige la aparición más cercana a los demás datos del mismo elemento. Los datos vacíos no se buscan.

Los datos sin respaldo se vuelven a preguntar, y solo ellos: una llamada corta con su contexto y el
mismo documento, hasta `retries` veces (1 por defecto, 0 para no hacerlo). Una respuesta nueva
reemplaza a la anterior si aparece en el documento, o si es `null` y el esquema lo permite. Los datos
confirmados y los que no se verifican no cambian. Cada vuelta queda en `corrections`,
con su modelo y sus tokens.

Con `escalate: { model, provider?, options? }`, lo que siga sin respaldo se pregunta una vez a un
modelo mayor. Lo que tampoco así se confirma queda en `review`, en el resultado y en `po_runs`, para
que lo revise una persona:

```ts
const { output, review } = await engine.run('convenio', { pdf });
// review: [{ step: 'datos', path: 'filas[2].monto', as: 'amount', value: 4832308 }]
db.collection('po_runs').find({ 'review.0': { $exists: true } }); // ejecuciones por revisar
```

Si el documento no se puede leer, la salida se conserva, no se vuelve a preguntar y todos sus datos
quedan en `review`; el motivo queda en `unreadable`, en la traza del paso.

Comprueba que el dato esté en el documento, no que esté en la fila correcta. Los montos se comparan
sin signo.

## Mediciones y límites

Con 12 documentos inventados de una página (4 diseños) en PDF con texto, imagen limpia y escaneo
malo, `gemini-3.1-flash-lite` y, como modelo mayor, `gemini-3.8-flash` ([`bench/results.md`](bench/results.md)):

| Modo | Datos correctos | Errores sin avisar | A revisión (con error) | Tiempo mediano |
|---|---|---|---|---|
| Sin verificar | 98,4 % | 31 de 1.896 | — | 3,0 s |
| Verificando | 98,8 % | 6 | 57 (16) | 4,5 s |
| Verificando + modelo mayor | 99,6 % | 6 | 43 (2) | 4,9 s |

- Verificar duplica, más o menos, los tokens de entrada del modelo chico: de 927 a 1.508 por documento.
  El modelo mayor sumó 579 de entrada y 2.741 de salida en promedio; con escaneos malos, más de 3.000.
- Con `gemini-3.8-flash` como modelo mayor hubo esperas de hasta 3 minutos. Con `gemini-3.5-flash` la
  exactitud fue la misma, con 38 tokens de salida en vez de 2.741 y un p95 de 11 s: es el recomendado.
  Comparación de modelos en [`bench/models.md`](bench/models.md).
- Carga ([`bench/load.md`](bench/load.md), con el modelo simulado): 600 ejecuciones verificadas, 8 a la
  vez y 2 lectores, en 6 minutos; memoria máxima del proceso 486 MB, sin crecimiento.

Límites:

- **Comprueba que el dato esté en el documento, no que esté en su fila.** Un valor equivocado que
  aparece en otra parte cuenta como respaldado: esos fueron los 6 errores sin avisar.
- En escaneos malos, el OCR no siempre confirma datos correctos: van a revisión aunque estén bien.
- Fechas en español e inglés; meses en otros idiomas no se reconocen.
- Un dato que el modelo deja vacío desde el principio no se pregunta de nuevo.
- Los topes de tokens pueden pasarse por lo que usen las llamadas que ya estaban en curso.
- Solo hay proveedor para Gemini; otro se agrega implementando `Provider`.

Para repetir las mediciones: `python3 bench/gen.py`, `GEMINI_API_KEY=… node bench/compare.mjs` y
`node --expose-gc bench/load.mjs`.

## Colecciones

- `po_routines`: versiones inmutables.
- `po_published`: qué versión usa cada rutina. Volver atrás es publicar la anterior.
- `po_runs`: traza por paso, con salida, intentos, tiempo y tokens. No guarda `input`, pero las
  salidas pueden contener datos del documento.

## Desarrollo

`pnpm test` levanta un MongoDB temporal. Para usar uno ya instalado:
`MONGOMS_SYSTEM_BINARY=$(which mongod) pnpm test`.

Ejemplo completo: `examples/overs.ts`.

## License

MIT or Apache-2.0, at your option. See `LICENSE-MIT` and `LICENSE-APACHE`.
