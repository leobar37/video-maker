# Task Anchor — E6: demo real de Elena para el sketch de los monitos

**Objetivo del usuario:** «separmaos las escenas, iniciemos un proyecto, determina que escena, vamos ad delegar que haga, el repo de elena, es decir la demo, deberiamos de encargarnsos, la escena otra y depsues cuando nos pasen lo de elena, concatenamos, ademas queiro que tenga acento peruano, revis la referencia de los monitos que acabamos de estudiar».

**Unidad única autorizada para el repo de Elena:** producir **E6 `e6-demo-elena`**, una demo real y legible de 12 segundos del flujo de restaurante que pueda operarse desde móvil, verificando antes las funciones existentes. No producir el sketch ni implementar funcionalidades de producto.

**Éxito observable:** entregar `capture.mp4` (1080×1920, CFR 30, 360 frames, H.264/yuv420p, sin audio), `handoff.json`, `qa.json` y `beats.md`, con evidencia de origen/acciones y sin datos privados, listos para insertar entre E5 y E7. Si el flujo móvil no está disponible o la captura requiere infraestructura no autorizada, devolver un bloqueo concreto; no simular ni declarar completada una demo inexistente.

## Goal y contexto

Probar visualmente una operación útil del restaurante en Elena, sin dar a entender que hay que comprar primero computadora, tablet e impresoras. El sketch abre con un monito preocupado por esos gastos. El amigo le responde «¡Pero no seas tonto, pues! ¿Vas a abrir un restaurante o una tienda de computadoras?» y da paso al producto.

- Required agent: agente ejecutor en el repo de Elena; cargar `feature-executor` y las skills de navegación/captura aplicables antes de actuar.
- Orchestration mode: handoff; producción de E6 paralela al elenco/sketch de video-maker.
- Analysis technique: none.
- Repo receptor: el repo de Elena confirmado por la sesión receptora. La ruta absoluta no se verificó desde video-maker; no asumir que es el cwd, no clonar ni crear worktree.
- Proyecto integrador: `/home/leobar37/code/video-maker/projects/elena-monitos-restaurante`.
- Fuente de orden/diálogos: `video.json`; dirección y contexto: `script/narration.md` dentro del proyecto.
- Responsable del montaje/guion/monitos/audio final: video-maker.
- Estado: handoff preparado, NO ejecutado ni recibido. No hay sesión/servicio de Elena confirmado.
- Dependencias: acceso a una demo existente y autorizada, ruta móvil funcional y recursos de marca reales. No depende de que los clips de monitos estén generados.

## Escena delegada

Este encargo corresponde únicamente al **bloque 2: la aplicación**. Video-maker produce el bloque 1 (inicio del sketch) y el bloque 3 (cierre). En el bloque 1, computadora/caja, tablet e impresora térmica aparecen brevemente como gráficos al nombrarlas, para aclarar la preocupación del personaje. Esos gráficos los prepara video-maker; el repo de Elena no debe mostrar ni producir hardware, sino la aplicación real.

**Entrada:** E5, monito tranquilo: «Mira, causa. Así trabajo yo con Elena.» Gesto de invitación y corte directo a la aplicación real; no hace falta un celular ni una interfaz generados.

**E6, propuesta de 3 beats de 4 s** (cerrar los nombres con el flujo realmente disponible):

1. **0–4 s: pedido.** Pantalla móvil real para seleccionar una mesa/pedido y un artículo ficticio ya disponible en el entorno de demo.
2. **4–8 s: confirmación.** Mostrar la acción y la confirmación real del registro/envío de ese pedido, SOLO si existe en una demo aislada y su mutación está autorizada. No ejecutar pedidos reales.
3. **8–12 s: control.** Mostrar una vista real que permita seguir el mismo pedido/estado. No sustituirla por ventas, cocina o facturación inexistentes.

El receptor verifica primero lectura de código/flujo y propone una sustitución acotada si estos beats no existen. Si no demuestra uso móvil útil, notificarlo antes de que video-maker genere E5. No inventar pantallas, funciones, cifras, ahorros, compatibilidad o promesas de «sin impresoras».

**Salida:** última pantalla estable; corte a E7: «¡Y yo haciendo mi lista de máquinas!».

## Final media contract

- `capture.mp4`: solo E6, exactamente 12 s / 360 frames; 1080×1920 9:16; CFR 30; H.264; pixel format yuv420p; SAR 1:1; sin pista de audio; sin música, voz, subtítulos quemados ni watermark añadido.
- Primera y última pantalla estables ≥0.5 s dentro de los 12 s. Evitar pantallas de carga, cursor errático, flashes y velocidad de reproducción artificial.
- Capturar una UI móvil real a viewport acorde con soporte existente; conservar fuente cruda. Puede encuadrarse sin deformar para entregar 1080×1920. Nunca estirar ni recortar controles importantes para llenar el lienzo.
- UI suficientemente legible para un teléfono, sin overlays que tapen acciones. Texto de interfaz real, no generado con IA; capturar idioma español si está disponible sin cambiar producto.
- No logos/CTA comerciales nuevos dentro de E6. Adjuntar rutas de recursos de marca autorizados y destino público correcto, si se conocen, para E9; no agregar imágenes descargadas sin procedencia.
- `beats.md`: acciones, marcas 0/4/8/12 s, ruta/pantalla verificada y propuesta de rótulo breve en español por beat. Claims sustentados y limitaciones. Describir acciones reales, no intención de implementación.
- `handoff.json`: `schemaVersion: 1`, `projectId: "elena-monitos-restaurante"`, `sceneId: "e6-demo-elena"`, `file: "capture.mp4"`, SHA-256 del MP4, duración/frames/fps/resolución, `audio: false`, revisión git de la app, ruta o comando de captura reproducible, viewport, entorno y datos ficticios usados, lista de capacidades verificadas/limitaciones, procedencia de recursos de marca si se entregan. No tokens, passwords ni URL/query secretas.
- `qa.json`: resultado real de ffprobe, conteo de frames, decode, inspección visual de los tres beats, hold de entrada/salida y privacidad. No marcar `pass` sin capturar/verificar el archivo.
- Entregar estos cuatro archivos juntos en una carpeta de E6 dentro del área existente de artefactos del repo receptor. Informar ruta absoluta o bundle local. No subir, publicar ni sincronizar a servidores por defecto.
- Destino de integración (video-maker, reservado al integrador): `projects/elena-monitos-restaurante/scenes/e6-demo-elena/{capture.mp4,handoff.json,qa.json,beats.md}`. El receptor NO escribe aquí ni cambia el guion.

## Audio y acento peruano

La actuación de ambos monitos será español peruano costeño/limeño natural, sin caricatura del acento. **E6 se entrega sin audio**: video-maker controla voz, ambiente y música para evitar doble narración y costuras. Proponer rótulos en español claro, no traducción inglesa ni frases regionales ajenas. No seleccionar una voz pagada ni generar narración desde Elena.

## Scope, ownership y no-goals

- Lectura: rutas relevantes de restaurante/UI móvil, scripts existentes de demo/captura, recursos de marca públicos y revisión actual de la app. No exploración general del monorepo.
- Escritura: únicamente artefactos y script de captura de E6 en el área existente correspondiente del repo de Elena; si no hay área, usar una carpeta local `tmp/video-maker/elena-monitos-restaurante/e6-demo-elena/`. No agregar otro motor de video ni wrapper de producción.
- Confirmar límites con el propietario antes de editar archivos compartidos. No editar código de negocio, componentes, auth, configuración de servicios o bases de datos para fabricar una demo.
- No generar monitos ni modificar E1–E5/E7–E9, branding canónico, presets, aprobaciones, infraestructura o código de video-maker. No usar datos de DEEX ni cuentas de otros clientes.
- No Docker, init, migraciones, seed/reset, DB push, instalación de dependencias ni arranque de servicios sin permiso específico. Lectura del estado/config antes de cualquier comando.
- No compras/gasto/modelos pagados, producción real, publicación, uploads o pedidos reales. Si la demo existente no contiene datos ficticios autorizados, reportar la dependencia; no poblarla por cuenta propia.
- No consultar ni capturar clientes, ventas, pagos, credenciales, PII o datos de terceros. Sesión de demo existente y aislada únicamente.

## Validation

Usar validación acotada después de producir la escena, no suites/builds/lint globales. En la carpeta de entrega:

```sh
ffprobe -v error -count_frames -show_entries stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,avg_frame_rate,nb_read_frames,sample_aspect_ratio:format=duration -of json capture.mp4
ffmpeg -v error -i capture.mp4 -f null -
sha256sum capture.mp4
```

Comprobar un único stream de video (sin audio), H.264/yuv420p, 1080×1920, SAR 1:1, frame rates 30/1, 360 frames y 12 s. Ver los 3 beats completos y entrada/salida; registrar legibilidad, causalidad del mismo pedido, ausencia de PII/secretos y match del SHA con `handoff.json`. Si falla, corregir solo la captura/artefactos propios, no el producto.

## Stop criteria y hallazgos fuera de alcance

Trabajar SOLO en E6 y los archivos necesarios dentro de ownership. Detenerse al entregar/verificar la escena, o pausar únicamente E6 si una dependencia externa impide capturarla.

Reparar regresiones propias dentro de ownership y verificar. Dejar bugs/fallos/mejoras preexistentes sin tocar; reportar evidencia mínima y causa incierta si corresponde. Si no bloquean, continuar sin investigarlos ni subdelegarlos. Si bloquean, notificar al integrador/propietario y esperar autorización explícita antes de ampliar alcance. Ni receptor ni integrador se autoautorizan por bloqueo o presupuesto sobrante. No limpiar, refactorizar, revertir, stagear ni hacer commits de cambios ajenos.

## Expected final report

Comenzar restatando Task Anchor: objetivo, unidad E6 y condición de éxito. Después:

1. Estado `completed`, `partial` o `blocked`; no llamar completed a un guion sin MP4.
2. Ruta absoluta del bundle y archivos creados; SHA-256 y metadatos verificados.
3. Flujo/rutas/revisión de Elena, acciones exactas y capacidades realmente demostradas.
4. Comandos y resultados de QA, inspección manual y limitaciones.
5. Recursos reales para E9 y claims que video-maker puede/no puede usar.
6. Dependencias bloqueadas y hallazgos fuera de alcance mínimos; siguiente acción del integrador: verificar recepción y ensamblar, no publicar.
