# Configuración de Firebase

## Crear recursos

1. Crea un proyecto en [Firebase Console](https://console.firebase.google.com/).
2. Registra una aplicación web y copia sus valores de configuración desde **Configuración del proyecto > General**.
3. En **Authentication > Proveedores**, activa **Correo electrónico/contraseña**.
4. En **Firestore Database**, crea la base de datos.
5. Publica las reglas de [`firestore.rules`](../firestore.rules). Cada cuenta solo puede acceder a documentos bajo `users/{uid}/` con su propio UID.

Firebase recomienda el SDK modular de JavaScript y que la aplicación web se registre en el proyecto antes de inicializarlo. Consulta la [guía oficial de configuración web](https://firebase.google.com/docs/web/setup) y la [guía oficial de reglas para Firestore](https://firebase.google.com/docs/firestore/security/rules-conditions).

## Configurar MyTime

1. Copia `.env.example` a `.env.local`.
2. Completa `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID` y `NEXT_PUBLIC_FIREBASE_APP_ID` con los valores de la aplicación web registrada.
3. Reinicia el servidor de desarrollo.

Estos valores corresponden a la configuración pública de una aplicación web Firebase. No añadas claves privadas de cuentas de servicio ni secretos administrativos al frontend.

## Datos y migración

La estructura de Firestore queda organizada por cuenta:

```text
users/{uid}                         Documento raíz de la cuenta
├── agenda/{YYYY-MM-DD}             Tareas de ese día
└── appState/
    ├── goals                       Objetivos y progreso
    └── metadata                    Estado de inicialización/migración
```

Al iniciar sesión, MyTime crea o actualiza `users/{uid}` con el UID y marcas de tiempo. El documento raíz hace visible la cuenta en la consola; las subcolecciones existentes se mantienen en sus rutas y no se duplican. Las reglas verifican que el UID de la sesión coincida con el dueño de los documentos. Al crear una cuenta por primera vez, MyTime copia los datos locales de ese navegador si no pertenecen a otra cuenta y no existe estado remoto. Desde entonces, Firestore sincroniza cambios entre sesiones y dispositivos.
