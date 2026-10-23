# Reordenamiento de canales y categorias

## Confirmar un cambio

El cliente confirma el cambio enviando un PATCH autenticado. El owner o un
miembro real con `ADMINISTRATOR` asignado por un rol puede reordenar canales.
`MANAGE_ROLES`, defaults y overrides de canal no conceden esta autoridad. El
reordenamiento de categorías continúa siendo exclusivo del owner.

```http
PATCH /servers/{serverId}/channels/{channelId}
Content-Type: application/json
X-User-Id: {ownerId}

{ "position": 0 }
```

Para mover a otra categoria en una posicion concreta, enviar tambien `categoryId`
(UUID del mismo servidor o null). Si cambia la categoria y se omite `position`,
se conserva el comportamiento anterior: agregar al final del destino.

```http
PATCH /servers/{serverId}/categories/{categoryId}
Content-Type: application/json
X-User-Id: {ownerId}

{ "position": 0 }
```

Ambas operaciones devuelven 200 y el DTO actualizado. Las posiciones empiezan en
cero. Dentro del mismo grupo se admite hasta la ultima posicion existente; al
mover un canal a otro grupo se admite tambien agregar al final. Repetir la
posicion actual no desplaza otros elementos. Una categoria conserva sus canales
al cambiar de posicion.

Los elementos intermedios se desplazan en la misma transaccion serializable,
con reintentos por conflictos concurrentes. No se modifican otros servidores ni
otros grupos de canales. Un fallo revierte todos los cambios.

## Errores

- 400: campos desconocidos, posicion no entera, negativa o fuera de rango, UUID
  invalido o categoria destino ajena al servidor.
- 401: identidad ausente o invalida.
- 403: actor que no es owner ni ADMINISTRATOR por rol asignado; no se modifica
  el orden.
- 404: servidor o elemento inexistente en el servidor indicado.
- 409: nombre duplicado en el grupo destino o conflicto de persistencia.
- 405, 413, 415 y 500: errores HTTP comunes del servicio.

## Lectura por los miembros

GET /servers/{serverId}/channels y GET /servers/{serverId}/categories devuelven
las posiciones persistidas para el owner y todos los miembros. El cliente debe
volver a consultar para reflejar cambios de otros usuarios; esta API no publica
notificaciones de reordenamiento en tiempo real.
