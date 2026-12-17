# Con y sin verificación

Generado por `node bench/compare.mjs` el 2026-12-17, con Gemini real: `gemini-3.1-flash-lite` y, como modelo mayor, `gemini-3.8-flash` con `thinkingLevel: LOW`.
12 documentos inventados de una página, en 4 diseños: tabla en español, tabla en inglés, texto corrido y tabla sin bordes. Cada uno como PDF con texto, imagen limpia y escaneo malo.
Los tokens son el promedio por documento, entrada + salida. Una sola corrida por caso.

## Resolución normal

### PDF con texto

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.1-flash-lite | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 630/632 (99.7 %) | 11/12 | 2 | — | 554 + 846 | 0 + 0 | 3.6 s |
| Verificando | 630/632 (99.7 %) | 11/12 | 2 | 2 (0 con error) | 619 + 848 | 0 + 0 | 3.1 s |
| Verificando + modelo mayor | 630/632 (99.7 %) | 11/12 | 2 | 2 (0 con error) | 619 + 848 | 112 + 2 | 3.2 s |

### Imagen limpia

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.1-flash-lite | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 621/632 (98.3 %) | 10/12 | 11 | — | 1114 + 846 | 0 + 0 | 3.1 s |
| Verificando | 621/632 (98.3 %) | 10/12 | 2 | 15 (9 con error) | 1603 + 866 | 0 + 0 | 5.4 s |
| Verificando + modelo mayor | 630/632 (99.7 %) | 11/12 | 2 | 6 (0 con error) | 1603 + 866 | 489 + 2697 | 5.0 s |

### Escaneo malo

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.1-flash-lite | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 614/632 (97.2 %) | 7/12 | 18 | — | 1114 + 847 | 0 + 0 | 3.0 s |
| Verificando | 623/632 (98.6 %) | 8/12 | 2 | 40 (7 con error) | 2303 + 909 | 0 + 0 | 5.4 s |
| Verificando + modelo mayor | 628/632 (99.4 %) | 9/12 | 2 | 35 (2 con error) | 2303 + 909 | 1135 + 5525 | 25.9 s |

### Los tres formatos juntos

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.1-flash-lite | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 1865/1896 (98.4 %) | 28/36 | 31 | — | 927 + 846 | 0 + 0 | 3.0 s |
| Verificando | 1874/1896 (98.8 %) | 29/36 | 6 | 57 (16 con error) | 1508 + 874 | 0 + 0 | 4.5 s |
| Verificando + modelo mayor | 1888/1896 (99.6 %) | 31/36 | 6 | 43 (2 con error) | 1508 + 874 | 579 + 2741 | 4.9 s |

## Resolución baja

### PDF con texto

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.1-flash-lite | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 632/632 (100.0 %) | 12/12 | 0 | — | 288 + 846 | 0 + 0 | 2.9 s |
| Verificando | 632/632 (100.0 %) | 12/12 | 0 | 2 (0 con error) | 331 + 848 | 0 + 0 | 3.0 s |
| Verificando + modelo mayor | 632/632 (100.0 %) | 12/12 | 0 | 2 (0 con error) | 331 + 848 | 112 + 2 | 2.8 s |

### Imagen limpia

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.1-flash-lite | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 611/632 (96.7 %) | 8/12 | 21 | — | 288 + 846 | 0 + 0 | 3.2 s |
| Verificando | 621/632 (98.3 %) | 9/12 | 3 | 14 (8 con error) | 610 + 879 | 0 + 0 | 5.5 s |
| Verificando + modelo mayor | 629/632 (99.5 %) | 10/12 | 3 | 6 (0 con error) | 610 + 879 | 475 + 513 | 5.7 s |

### Escaneo malo

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.1-flash-lite | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 601/632 (95.1 %) | 5/12 | 31 | — | 288 + 846 | 0 + 0 | 3.0 s |
| Verificando | 609/632 (96.4 %) | 5/12 | 5 | 51 (18 con error) | 946 + 927 | 0 + 0 | 5.8 s |
| Verificando + modelo mayor | 625/632 (98.9 %) | 8/12 | 5 | 35 (2 con error) | 962 + 932 | 1298 + 3057 | 11.8 s |

### Los tres formatos juntos

| Modo | Datos correctos | Documentos perfectos | Errores sin avisar | A revisión humana | Tokens gemini-3.1-flash-lite | Tokens gemini-3.8-flash | Tiempo mediano |
|---|---|---|---|---|---|---|---|
| Sin verificar | 1844/1896 (97.3 %) | 25/36 | 52 | — | 288 + 846 | 0 + 0 | 2.9 s |
| Verificando | 1862/1896 (98.2 %) | 26/36 | 8 | 67 (26 con error) | 629 + 885 | 0 + 0 | 4.5 s |
| Verificando + modelo mayor | 1886/1896 (99.5 %) | 30/36 | 8 | 43 (2 con error) | 634 + 886 | 628 + 1190 | 5.3 s |
