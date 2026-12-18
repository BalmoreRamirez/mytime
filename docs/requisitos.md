# Requisitos del producto — borrador

**Estado:** borrador para revisión  
**Producto:** MyTime  
**Etapa:** frontend con Firebase Authentication y Cloud Firestore

## 1. Visión

Ayudar a una persona a organizar su tiempo día a día y sostener objetivos personales con pasos programados, seguimiento visible y ajustes cuando el día no alcanza.

El éxito se entiende como el cumplimiento progresivo de los objetivos que la persona defina. La app facilita planificación y seguimiento; no promete ni decide por la persona qué significa tener éxito.

## 2. Usuario y alcance

- Un único usuario: la persona que usa la app para organizarse a sí misma.
- La primera etapa de producto cubre agenda, objetivos, planificación, registro de cumplimiento, resolución de conflictos de tiempo y persistencia remota para la cuenta personal.
- El trabajo inmediato consiste en completar y revisar esta documentación SDD.
- La implementación, una vez aprobada la especificación, será primero de frontend con Next.js y Tailwind CSS.
- Firebase Authentication proporciona acceso con correo y contraseña. Cloud Firestore guarda los objetivos y cada fecha de agenda en documentos separados bajo el UID de la cuenta; las reglas impiden leer o modificar datos de otra persona.
- La configuración del proyecto Firebase se entrega mediante variables `NEXT_PUBLIC_FIREBASE_*`; no se guardan credenciales privadas de servicio en el frontend.
- La migración inicial conserva los datos locales existentes al crear el estado remoto de una cuenta. Cuando ya exista estado remoto, este es la fuente de verdad.

## 3. Tipos de objetivo identificados

La app debe poder representar actividades recurrentes y objetivos de proyectos personales, incluyendo ejemplos iniciales:

- Hacer ejercicio (por ejemplo, todos los días o cuatro días a la semana).
- Estudiar inglés.
- Leer.
- Descansar o dormir.
- Estudiar la Biblia.
- Trabajar en proyectos personales.

Estos son ejemplos y no una lista cerrada ni objetivos precargados confirmados.

## 4. Requisitos funcionales

### RF-01 — Definir objetivos y duración

La persona puede crear un objetivo y definir cuánto tiempo desea dedicarle por día en que aplique. La frecuencia del objetivo debe poder expresar al menos cada día o un número de días por semana. Quedan por acordar los días concretos, excepciones y objetivos sin duración fija.

### RF-02 — Crear agenda diaria

La persona puede consultar la agenda de un día y ver las actividades planificadas, su duración y su estado de cumplimiento.

### RF-03 — Planificación manual

La persona puede colocar actividades en la agenda definiendo hora de inicio y fin (o duración). La interacción exacta y el tratamiento de solapamientos quedan pendientes de diseño.

### RF-04 — Planificación automática

La app puede proponer horarios para objetivos que correspondan a un día, respetando el tiempo disponible y las reglas de combinación configuradas. La persona debe poder revisar y aceptar o ajustar la propuesta antes de aplicarla. Ventanas disponibles, prioridades y estrategia de orden son preguntas abiertas.

### RF-05 — Seguimiento diario

Cada actividad planificada puede marcarse como **completada** o **pendiente**. Las actividades asociadas a un objetivo registran el tiempo dedicado al completarlas.

### RF-06 — Actividades combinables

Al configurar un objetivo, la persona puede indicar si se puede combinar en el mismo intervalo con otros objetivos y especificar con cuáles. La app solo debe proponer combinaciones autorizadas.

Ejemplo aceptable: escuchar una charla mientras se hace ejercicio, si la persona configuró esa combinación.

Ejemplos que no deben proponerse: leer mientras se duerme o realizar ambas actividades a la vez cuando sean incompatibles.

La autorización es simétrica: A y B solo se combinan cuando ambos objetivos se permiten mutuamente. Una combinación ocupa un solo bloque cuya duración es la mayor duración diaria de sus objetivos. Al terminar, cada objetivo se marca y registra por separado; los minutos reales se guardan por objetivo. Las estadísticas de tiempo total cuentan una vez el tiempo compartido para evitar duplicarlo.

### RF-07 — Resolver falta de tiempo

Cuando las actividades excedan el tiempo disponible, la app pregunta qué hacer. Para cada actividad afectada, debe ofrecer como mínimo:

1. Dejarla sin horario por ahora.
2. Combinarla en el mismo intervalo con otra actividad compatible.
3. Programarla en otra fecha.

No debe mover ni combinar actividades silenciosamente. La app presenta opciones y la persona elige. Quedan pendientes el orden de presentación, el mecanismo de selección de fecha y qué ocurre si se descartan todas las opciones.

### RF-08 — Vincular actividades con objetivos

Al crear una actividad de agenda, la persona puede asociarla opcionalmente con uno de sus objetivos y desvincularla después. Desvincular elimina la asociación para futuros cambios de cumplimiento, sin borrar la actividad ni el progreso que ya quedó registrado en el objetivo. Al completar una actividad aún vinculada, registra el tiempo dedicado; la actividad queda completada y el objetivo registra ese día como cumplido. Si hay varias actividades vinculadas al mismo objetivo y fecha, el tiempo del objetivo es la suma del tiempo dedicado a las actividades completadas. La asociación y el progreso se conservan en Cloud Firestore junto con la agenda y los objetivos. Las actividades no vinculadas mantienen su flujo de cumplimiento independiente.

## 5. Criterios de aceptación iniciales

- CA-01: Es posible especificar un objetivo de ejercicio diario y otro de cuatro días por semana con una duración diaria definida.
- CA-02: La agenda de un día muestra las actividades con hora/duración y estado pendiente o completado.
- CA-03: La persona puede planificar una actividad manualmente y solicitar una propuesta automática.
- CA-04: La propuesta automática no ocupa tiempo fuera de la disponibilidad definida y deja visibles las actividades que no pudo ubicar.
- CA-05: Ante falta de tiempo, la app solicita una decisión entre dejar sin horario, combinar con una actividad compatible o mover a otra fecha.
- CA-06: El planificador no propone combinaciones no permitidas por la configuración de la persona.
- CA-07: Una combinación confirmada se representa en un intervalo compartido con la duración del objetivo más largo; el cumplimiento y los minutos reales de cada objetivo se registran por separado y el total general no duplica el tiempo compartido.
- CA-08: Una actividad puede vincularse a un objetivo; al completarla se registra el tiempo dedicado en la actividad y se refleja el cumplimiento y tiempo acumulado en el objetivo para esa fecha, conservándose en Firestore.
- CA-09: Una actividad vinculada puede desvincularse desde la agenda; la asociación deja de aplicar a futuros cambios y se conserva la actividad con el progreso previamente registrado.
- CA-10: Una persona puede crear cuenta, iniciar sesión, restablecer su contraseña y cerrar sesión con Firebase Authentication.
- CA-11: Los objetivos y cada fecha de agenda se cargan y guardan en Cloud Firestore bajo la cuenta autenticada y permanecen disponibles al iniciar sesión desde otro dispositivo.
- CA-12: Las reglas de Firestore permiten el acceso únicamente al UID propietario de los datos.
- CA-13: Al primer inicio de sesión, los datos locales se copian a Firestore solo si la cuenta todavía no tiene estado remoto.

## 6. Fuera de alcance por ahora

- Backend propio, API propia, autenticación multiusuario avanzada e integraciones ajenas a Firebase.
- Publicación, despliegue e integraciones con calendarios o dispositivos.
- Métricas o recomendaciones que definan automáticamente el “éxito” de la persona.
- Recordatorios y notificaciones, hasta decidir si se necesitan.

## 7. Preguntas abiertas para cerrar el borrador

1. ¿En qué horarios suele estar disponible cada día y cómo se indican pausas o compromisos fijos?
2. ¿La frecuencia semanal requiere elegir días específicos (por ejemplo, lunes, miércoles y viernes) o basta con “4 días cualesquiera”?
3. La combinación usa un bloque compartido del tiempo más largo y registra por separado el avance y los minutos reales de cada objetivo.
4. ¿Qué debe ocurrir si una actividad queda pendiente al terminar el día: conservarla, reprogramarla automáticamente o preguntar?
5. ¿Se necesita registrar tiempo real además de marcar completada/pendiente?
6. ¿Qué estrategia de respaldo y recuperación se necesita para la información guardada en Firestore?
7. ¿La app debe mostrar progreso por día, semana y objetivo? ¿Qué vista expresa mejor el avance hacia el cumplimiento?
8. ¿Qué significa para ti “llegar al éxito del cumplimiento”: completar cada día, sostener una frecuencia semanal, alcanzar hitos de proyecto u otra medida?
