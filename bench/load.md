# Prueba de carga

Generado por `node --expose-gc bench/load.mjs 600 8 2` el 2026-12-17.
600 ejecuciones con verificación, 8 a la vez, 2 lectores de `lightocr`, en un proceso. Los 36 archivos de
`gen.py` en rueda: un tercio PDF con texto, un tercio imagen limpia y un tercio escaneo malo. MongoDB real (en memoria).
El modelo es simulado: tarda de 0,8 a 3,2 s por llamada y altera el 5 % de los montos, que se vuelven a preguntar.
La memoria es la de este proceso, con los lectores; no incluye la de MongoDB.

## Tiempo

- **600 ejecuciones en 367 s: 98 por minuto.**
- Por ejecución: mediana 4.8 s, p95 7.9 s, máximo 10.9 s.
- Guardadas como completadas en `po_runs`: 600. Con un dato distinto al verdadero: 7. Datos a revisión: 688.

## Memoria

- **Máximo: 486 MB** de memoria residente; montón de JavaScript 43 MB; memoria externa 53 MB.
- Montón tras recoger la basura: 19.3 MB en el primer tercio y 20.2 MB en el último.
  Pendiente en la segunda mitad: 0.05 MB cada 100 ejecuciones.
- Memoria residente tras recoger la basura: 466 MB en el primer tercio y 457 MB en el último.
  Pendiente en la segunda mitad: -13.7 MB cada 100 ejecuciones.

| Ejecuciones | Montón tras recoger la basura, MB | Memoria residente, MB |
|---|---|---|
| 50 | 19.6 | 483 |
| 100 | 18.6 | 464 |
| 150 | 18.8 | 466 |
| 200 | 19.7 | 467 |
| 250 | 20.0 | 468 |
| 300 | 19.9 | 469 |
| 350 | 20.1 | 469 |
| 400 | 20.0 | 469 |
| 450 | 20.0 | 469 |
| 500 | 20.4 | 469 |
| 550 | 20.3 | 469 |
| 600 | 20.0 | 420 |
