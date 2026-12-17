# Con y sin verificación

Generado por `SMALL=gemini-3.5-flash-lite LARGE=gemini-3.8-flash node bench/compare.mjs` el 2026-12-17, con Gemini real: `gemini-3.5-flash-lite` y, como modelo mayor, `gemini-3.8-flash` con `thinkingLevel: LOW`.
12 documentos inventados de una página, en 4 diseños: tabla en español, tabla en inglés, texto corrido y tabla sin bordes. Cada uno como PDF con texto, imagen limpia y escaneo malo.
Los tokens son el promedio por documento, entrada + salida. Una sola corrida por caso.

## Resolución normal

### PDF con texto

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.5-flash-lite | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 630/632 (99.7 %) | 11/12 | 2 | — | 554 + 857 | 0 + 0 | 3.2 s |
| Verificando | 632/632 (100.0 %) | 12/12 | 0 | 2 (0 con error) | 619 + 860 | 0 + 0 | 3.4 s |
| Verificando + modelo mayor | 632/632 (100.0 %) | 12/12 | 0 | 2 (0 con error) | 619 + 857 | 112 + 2 | 3.3 s |

### Imagen limpia

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.5-flash-lite | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 605/632 (95.7 %) | 9/12 | 27 | — | 1114 + 849 | 0 + 0 | 3.2 s |
| Verificando | 606/632 (95.9 %) | 10/12 | 3 | 29 (23 con error) | 1800 + 872 | 0 + 0 | 5.1 s |
| Verificando + modelo mayor | 627/632 (99.2 %) | 9/12 | 5 | 6 (0 con error) | 1972 + 896 | 581 + 344 | 5.3 s |

### Escaneo malo

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.5-flash-lite | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 619/632 (97.9 %) | 9/12 | 13 | — | 1114 + 853 | 0 + 0 | 3.2 s |
| Verificando | 620/632 (98.1 %) | 10/12 | 2 | 43 (10 con error) | 2274 + 900 | 0 + 0 | 5.6 s |
| Verificando + modelo mayor | 629/632 (99.5 %) | 10/12 | 2 | 34 (1 con error) | 2280 + 871 | 1012 + 2941 | 10.7 s |

### Los tres formatos juntos

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.5-flash-lite | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 1854/1896 (97.8 %) | 29/36 | 42 | — | 927 + 853 | 0 + 0 | 3.2 s |
| Verificando | 1858/1896 (98.0 %) | 32/36 | 5 | 74 (33 con error) | 1564 + 877 | 0 + 0 | 4.5 s |
| Verificando + modelo mayor | 1888/1896 (99.6 %) | 31/36 | 7 | 42 (1 con error) | 1624 + 875 | 568 + 1096 | 5.1 s |
