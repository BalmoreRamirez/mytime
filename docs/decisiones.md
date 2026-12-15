# Registro de decisiones — borrador

Las decisiones siguientes reflejan lo indicado por el usuario hasta ahora. Estado **confirmada** significa que el usuario lo expresó; la arquitectura y detalles aún pueden requerir ampliación.

| ID | Decisión | Estado |
|---|---|---|
| D-001 | Cada cuenta usa MyTime como herramienta personal y mantiene su agenda privada. | Confirmada |
| D-002 | El producto combina agenda diaria con seguimiento de objetivos hasta su cumplimiento. | Confirmada |
| D-003 | Cada objetivo define de antemano el tiempo deseado por día aplicable. | Confirmada |
| D-004 | Las actividades se pueden marcar como completadas o pendientes. | Confirmada |
| D-005 | Se admiten planificación manual y distribución automática de actividades. | Confirmada |
| D-006 | Cuando no alcance el tiempo, la app pregunta si dejar sin horario, combinar con otra actividad o mover a otra fecha. | Confirmada |
| D-007 | La persona configura si una actividad se combina y con cuáles otras; no se deben sugerir pares incompatibles. | Confirmada |
| D-008 | La aplicación web usa Next.js y Tailwind CSS. | Confirmada |
| D-009 | La implementación inicial no incluía backend; este alcance fue reemplazado por D-013. | Supersedida |
| D-010 | Una actividad puede vincularse opcionalmente a un objetivo; completar actividades vinculadas registra tiempo real y actualiza el cumplimiento y el total de tiempo del objetivo para esa fecha. | Confirmada |
| D-011 | El nombre de la aplicación es MyTime. | Confirmada |
| D-012 | El logo combina agenda/calendario, reloj y verificación para representar organización del tiempo, valor del presente y cumplimiento de objetivos. | Confirmada |
| D-013 | Firebase Authentication y Cloud Firestore serán la primera solución de autenticación y persistencia remota. | Confirmada |
| D-014 | La autenticación inicial usa correo y contraseña; cada cuenta solo accede a sus propios datos en Firestore. | Propuesta para esta implementación |

## Por decidir

- Persistencia de datos durante la fase frontend.
- Horarios disponibles, actividades fijas, pausas y preferencias de planificación.
- Significado de frecuencia, y días elegidos para actividades semanales.
- Cálculo del tiempo objetivo y cumplimiento para actividades combinadas.
- Tratamiento de pendientes al cambiar de día.
- Métricas de avance y definición personal de éxito.
- Detalles visuales, accesibilidad, dispositivos objetivo y navegación.
- Si el tiempo real de una actividad combinada debe acreditarse íntegro a cada objetivo asociado.
- Configuración del proyecto Firebase, dominio autorizado, proveedor de correo/contraseña y reglas desplegadas en Firebase Console.
