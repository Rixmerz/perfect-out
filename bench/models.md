# Comparación de modelos

Mismos 12 documentos inventados (`gen.py`), en PDF con texto, imagen limpia y escaneo malo; resolución
normal; 1.896 datos por fila; una corrida por caso. Detalle en `results*.md`; se repite con
`SMALL=… LARGE=… OUT=… RESOLUTIONS=normal node bench/compare.mjs`. Generado el 2026-12-17.

## Modelo principal solo, sin verificar

| Modelo | Datos correctos | PDF / imagen limpia / escaneo malo | Tokens por documento | Tiempo mediano | p95 |
|---|---|---|---|---|---|
| gemini-3.1-flash-lite | 98,4 % | 99,7 / 98,3 / 97,2 % | 927 + 846 | 3,0 s | 4,3 s |
| gemini-3.5-flash-lite | 97,8 % | 99,7 / 95,7 / 97,9 % | 927 + 853 | 3,2 s | 3,9 s |
| gemini-3.8-flash (thinking LOW) | 95,6 % | 98,4 / 91,8 / 96,7 % | 927 + 688 | 6,2 s | 9,9 s |

## Verificando, con modelo mayor para lo dudoso

| Principal → mayor | Datos correctos | Errores sin avisar | A revisión (con error) | Tokens mayor por documento | Tiempo mediano | p95 |
|---|---|---|---|---|---|---|
| 3.1-flash-lite → 3.8-flash | 99,6 % | 6 | 43 (2) | 579 + 2.741 | 4,9 s | 174 s |
| 3.5-flash-lite → 3.8-flash | 99,6 % | 7 | 42 (1) | 568 + 1.096 | 5,1 s | 78 s |
| **3.1-flash-lite → 3.5-flash** | **99,6 %** | 6 | 42 (1) | **579 + 38** | 5,5 s | **11 s** |
| 3.8-flash → 3.8-flash | 99,4 % | 11 | 42 (0) | — | 8,4 s | 112 s |

El modelo mayor recibe la imagen en alta resolución. `gemini-3.8-flash` va con `thinkingLevel: LOW` y
`gemini-3.5-flash` sin él.

## Conclusiones

- **La mejor combinación medida es `gemini-3.1-flash-lite` con `gemini-3.5-flash` como modelo mayor:**
  la misma exactitud que con `gemini-3.8-flash`, unos 70 veces menos tokens de salida en el modelo
  mayor y sin las esperas largas (p95 de 11 s en lugar de 174 s).
- `gemini-3.5-flash-lite` no mejora a `gemini-3.1-flash-lite`: tiene menos errores en escaneos malos
  y más en imágenes limpias.
- Un modelo más grande no reemplaza la verificación: `gemini-3.8-flash` solo acertó menos que
  `gemini-3.1-flash-lite` solo. No investigué por qué.
- `gemini-3.8-flash` tiene esperas largas ocasionales aun con `thinkingLevel: LOW`: una tardó 391 s.
