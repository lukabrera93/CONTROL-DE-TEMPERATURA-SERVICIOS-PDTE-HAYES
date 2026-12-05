# Especificación de Seguridad de Firestore — ControlTerm

## 1. Invariantes de Datos
1. **Aislamiento estricto por propietario**: Todo documento bajo `/users/{userId}` y sus subcolecciones (`/services`, `/weeks`, `/backups`) pertenece exclusivamente al usuario autenticado con correo verificado (`request.auth.uid == userId && request.auth.token.email_verified == true`).
2. **Integridad del padre (Master Gate)**: Ningún documento de subcolección puede leerse individualmente ni escribirse si el documento padre `/users/{userId}` no existe o su campo `uid` no coincide con `request.auth.uid`.
3. **Inmutabilidad e integridad temporal**: Los campos `ownerId` / `uid` y `createdAt` son inmutables tras su creación, y tanto `createdAt` como `updatedAt` deben coincidir con `request.time`.
4. **Cero campos fantasma y límites de tamaño**: Todos los documentos validan `keys().hasAll(...)` y `keys().hasOnly(...)` más límites de longitud para cadenas y mapas.
5. **Consultas `list` seguras**: Toda regla `allow list` exige `isVerifiedOwner(userId)` y `resource.data.ownerId == request.auth.uid`.

## 2. Payloads Adversarios ("Dirty Dozen") que deben recibir `PERMISSION_DENIED`
1. **Lectura sin autenticación**: `get /users/u1` con `auth == null`.
2. **Correo no verificado**: `create /users/u1` con `email_verified: false`.
3. **Suplantación de identidad en propietario**: `create /users/u1/services/s1` con `ownerId: "otro_usuario"`.
4. **Acceso cruzado de lectura**: `get /users/u1/services/s1` autenticado como `u2` (protege PII de contactos).
5. **Campo fantasma en creación (Shadow Write)**: `create /users/u1` incluyendo `isAdmin: true`.
6. **Campo fantasma en actualización (Shadow Update)**: `update /users/u1/services/s1` añadiendo `extraPrivilege: true`.
7. **Alteración de campo inmutable**: `update /users/u1/services/s1` cambiando `ownerId` o `createdAt`.
8. **Timestamp falsificado por cliente**: `create /users/u1/weeks/2026-12-07` con `createdAt` distinto de `request.time`.
9. **ID envenenado en ruta**: `create /users/u1/services/bad$id/extra` o ID > 128 caracteres.
10. **Desbordamiento de tamaño de texto (DoW)**: `create /users/u1/services/s1` con `name` de > 120 caracteres.
11. **Formato de semana inválido**: `create /users/u1/weeks/lunes-invalido` que no cumple `^[0-9]{4}-[0-9]{2}-[0-9]{2}$`.
12. **Modificación de copia de respaldo inmutable**: `update /users/u1/backups/b1` (los respaldos son de solo creación/lectura/eliminación).
