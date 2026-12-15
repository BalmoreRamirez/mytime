# Plan de trabajo SDD — borrador

## Fase 0 — Descubrimiento y requisitos

- Capturar usuario, objetivos, reglas de agenda y casos de falta de tiempo.
- Resolver preguntas abiertas que cambian el comportamiento del producto.
- Aprobar alcance y criterios de aceptación.

**Estado:** en curso.

## Fase 1 — Diseño de experiencia y arquitectura frontend

- Definir flujos: crear objetivo, configurar disponibilidad, planificar manualmente, generar propuesta, resolver exceso de agenda y marcar cumplimiento.
- Definir vistas principales, estados vacíos, errores y diseño adaptable.
- Especificar el modelo de datos del frontend y su persistencia temporal.
- Confirmar estructura de Next.js y Tailwind CSS antes de implementar.

**Estado:** cerrada para el alcance de autenticación y persistencia Firebase; las decisiones pendientes del planificador continúan abiertas.

## Fase 2 — Implementación frontend y Firebase

- Implementar la experiencia frontend y autenticación/persistencia aprobadas.
- Conectar Firebase Authentication y Cloud Firestore con reglas por usuario.
- Conservar los datos locales existentes al inicializar por primera vez una cuenta.
- Probar criterios de aceptación y casos de compatibilidad de actividades.
- Mantener explícitos los límites de persistencia local frente a backend.

**Estado:** integración de código preparada; falta configurar y activar el proyecto Firebase.

**Estado:** pendiente de aprobación de especificación.

## Fase 3 — Servicios posteriores

- Evaluar servicios adicionales, respaldos y recuperación a partir del uso validado.
- Mantener fuera del alcance actual una API propia o backend adicional.

**Estado:** fuera de la etapa inicial.
