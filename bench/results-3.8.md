# Con y sin verificación

Generado por `SMALL=gemini-3.8-flash LARGE=gemini-3.8-flash node bench/compare.mjs` el 2026-12-17, con Gemini real: `gemini-3.8-flash` y, como modelo mayor, `gemini-3.8-flash` con `thinkingLevel: LOW`.
12 documentos inventados de una página, en 4 diseños: tabla en español, tabla en inglés, texto corrido y tabla sin bordes. Cada uno como PDF con texto, imagen limpia y escaneo malo.
Los tokens son el promedio por documento, entrada + salida. Una sola corrida por caso.

## Resolución normal

### PDF con texto

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.8-flash | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 622/632 (98.4 %) | 11/12 | 10 | — | 554 + 598 | 554 + 598 | 6.1 s |
| Verificando | 630/632 (99.7 %) | 11/12 | 2 | 2 (0 con error) | 720 + 711 | 720 + 711 | 6.6 s |
| Verificando + modelo mayor | 630/632 (99.7 %) | 11/12 | 2 | 2 (0 con error) | 832 + 739 | 832 + 739 | 6.4 s |

### Imagen limpia

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.8-flash | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 580/632 (91.8 %) | 7/12 | 52 | — | 1114 + 650 | 1114 + 650 | 6.6 s |
| Verificando | 629/632 (99.5 %) | 10/12 | 3 | 6 (0 con error) | 1688 + 779 | 1688 + 779 | 9.0 s |
| Verificando + modelo mayor | 626/632 (99.1 %) | 8/12 | 6 | 6 (0 con error) | 2376 + 2293 | 2376 + 2293 | 11.6 s |

### Escaneo malo

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.8-flash | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 611/632 (96.7 %) | 10/12 | 21 | — | 1114 + 816 | 1114 + 816 | 6.3 s |
| Verificando | 629/632 (99.5 %) | 10/12 | 3 | 34 (0 con error) | 2384 + 4710 | 2384 + 4710 | 11.2 s |
| Verificando + modelo mayor | 629/632 (99.5 %) | 10/12 | 3 | 34 (0 con error) | 3357 + 5362 | 3357 + 5362 | 16.4 s |

### Los tres formatos juntos

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.8-flash | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 1813/1896 (95.6 %) | 28/36 | 83 | — | 927 + 688 | 927 + 688 | 6.2 s |
| Verificando | 1888/1896 (99.6 %) | 31/36 | 8 | 42 (0 con error) | 1598 + 2067 | 1598 + 2067 | 9.2 s |
| Verificando + modelo mayor | 1885/1896 (99.4 %) | 29/36 | 11 | 42 (0 con error) | 2188 + 2798 | 2188 + 2798 | 8.4 s |
