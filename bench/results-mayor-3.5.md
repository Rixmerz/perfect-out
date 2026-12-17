# Con y sin verificación

Generado por `SMALL=gemini-3.1-flash-lite LARGE=gemini-3.5-flash node bench/compare.mjs` el 2026-12-17, con Gemini real: `gemini-3.1-flash-lite` y, como modelo mayor, `gemini-3.5-flash` con `thinkingLevel: LOW`.
12 documentos inventados de una página, en 4 diseños: tabla en español, tabla en inglés, texto corrido y tabla sin bordes. Cada uno como PDF con texto, imagen limpia y escaneo malo.
Los tokens son el promedio por documento, entrada + salida. Una sola corrida por caso.

## Resolución normal

### PDF con texto

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.1-flash-lite | Tokens gemini-3.5-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 630/632 (99.7 %) | 11/12 | 2 | — | 554 + 846 | 0 + 0 | 3.1 s |
| Verificando | 630/632 (99.7 %) | 11/12 | 2 | 2 (0 con error) | 619 + 848 | 0 + 0 | 3.3 s |
| Verificando + modelo mayor | 630/632 (99.7 %) | 11/12 | 2 | 2 (0 con error) | 619 + 848 | 112 + 2 | 3.1 s |

### Imagen limpia

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.1-flash-lite | Tokens gemini-3.5-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 621/632 (98.3 %) | 10/12 | 11 | — | 1114 + 846 | 0 + 0 | 3.4 s |
| Verificando | 621/632 (98.3 %) | 10/12 | 2 | 15 (9 con error) | 1603 + 866 | 0 + 0 | 5.4 s |
| Verificando + modelo mayor | 630/632 (99.7 %) | 11/12 | 2 | 6 (0 con error) | 1603 + 866 | 489 + 64 | 5.6 s |

### Escaneo malo

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.1-flash-lite | Tokens gemini-3.5-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 614/632 (97.2 %) | 7/12 | 18 | — | 1114 + 847 | 0 + 0 | 3.1 s |
| Verificando | 623/632 (98.6 %) | 8/12 | 2 | 40 (7 con error) | 2303 + 909 | 0 + 0 | 5.7 s |
| Verificando + modelo mayor | 629/632 (99.5 %) | 10/12 | 2 | 34 (1 con error) | 2303 + 909 | 1135 + 49 | 8.2 s |

### Los tres formatos juntos

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.1-flash-lite | Tokens gemini-3.5-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 1865/1896 (98.4 %) | 28/36 | 31 | — | 927 + 846 | 0 + 0 | 3.2 s |
| Verificando | 1874/1896 (98.8 %) | 29/36 | 6 | 57 (16 con error) | 1508 + 874 | 0 + 0 | 5.0 s |
| Verificando + modelo mayor | 1889/1896 (99.6 %) | 32/36 | 6 | 42 (1 con error) | 1508 + 874 | 579 + 38 | 5.5 s |
