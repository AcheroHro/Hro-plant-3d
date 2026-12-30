# Achero Plant 3D

App web para modelar cañerías desde el teléfono, compatible con AutoCAD Plant 3D. Se usa en taller y en obra, también sin señal. Un error en una medida termina en un caño mal cortado.

El dueño del proyecto es cañista, no programador. Hablale en castellano rioplatense simple. Código, comentarios, commits y textos de la app: en castellano, como los que ya están.

## Lo que no se puede romper

Lo que se entrega y se fabrica es el **PCF** y el **PDF** (isométricos, vistas y listas).

- **Medidas:** cada corte de la lista coincide con el largo del caño del modelo. El sobrelargo de una soldadura de campo se suma aparte.
- **Trazado:** la medida que se escribe es de centro a centro. El isométrico acota con ese mismo criterio.
- **PCF importado:** si no se tocó nada, vuelve idéntico. Si se cambió algo, se reescribe solo eso. Se conservan SKEY, descripción y spec.
- **PCF para Plant 3D** (`target: 'plant'`): CRLF, spec por pieza, sin WELD, GASKET ni BOLT. Es el formato que Plant 3D aceptó. Las soldaduras y juntas van solo en `'isogen'`.
- **PDF:** sin textos encimados y con todo dentro de la hoja. Lo que no entra pasa a otra hoja; nunca se omite callado.
- **Proyectos guardados:** los que ya están en el teléfono tienen que seguir abriendo.

No cambies ni borres un test de estos puntos para que pase. Si te parece que el test está mal, explicá por qué y preguntá.

## Datos y medidas

- Todo se calcula en milímetros.
- Las medidas de accesorios salen de las specs. No inventes ni redondees una medida que falta: avisá.
- Si un dato no coincide con el plano, el PCF o la spec, mostrá los dos valores y preguntá cuál vale.

## Comandos

```bash
npm ci
npm run dev        # http://localhost:3000
npm test           # todas las pruebas
npx vitest run src/core/drawings   # solo una carpeta
npx tsc --noEmit   # tipos
npm run build
```

GitHub corre tipos, pruebas y build en cada pull request.

## Dónde está cada cosa

- `src/core/graph`: modelo de la cañería (piezas, uniones, soportes)
- `src/core/importers`, `exporters` y `pcf`: PCF de entrada y salida
- `src/core/drawings`: isométricos, vistas, tablas y PDF
- `src/core/spools`, `cutting` y `welds`: spools, plan de corte y soldaduras
- `src/core/specs`: lectura de specs de Plant 3D (`.pspc`, `.pspx`)
- `src/persistence`: proyectos guardados y respaldos
- `src/store`: estado de la app. `src/ui` y `src/viewport`: pantallas y visor 3D
- `test-fixtures`: PCF y specs reales para las pruebas. No los edites para que pase un test.

Las cuentas nuevas van en `src/core`, con su prueba, y no en las pantallas.

## Cómo trabajar

1. Hacé solo lo pedido. Si ves otro problema, avisalo aparte.
2. Si se corrige un error, primero escribí una prueba que falle por ese error. Si vino de un archivo de obra, usá ese archivo.
3. Corré pruebas, tipos y build.
4. Si cambió una pantalla, miralo en tamaño teléfono.
5. Si cambió un plano, generá el PDF y miralo.

### Revisión antes de proponer el cambio

Releé el cambio completo buscando qué puede romper en otra parte:

- ¿Quién más usa lo que cambió? Buscá todos los usos.
- ¿Afecta medidas, PCF, PDF o proyectos guardados?
- ¿Sigue andando sin señal y con modelos grandes en el teléfono?

Seguí cada sospecha hasta confirmarla o descartarla. Informá solo problemas reales, con su gravedad verdadera.

### Probar con evidencia

Para decir que algo quedó arreglado, compará el antes y el después con el mismo caso, y cerrá con uno de estos:

- **Verificado:** el resultado cambió como se esperaba.
- **No verificado:** sigue igual o empeoró.
- **No concluyente:** no se pudo comparar bien. Decí por qué.

Que Plant 3D acepte un PCF no se puede probar acá. Si cambió el exportador, pedile al dueño que importe uno con "PCF to Pipe" y revise que entren todas las piezas.

### Al terminar

Contá en pocas líneas qué cambia para quien usa la app, qué probaste y qué falta probar a mano. Trabajá en una rama y abrí un pull request. Cuando pruebas, tipos y build den bien en GitHub, pasalo vos a `main`. Si algo falla, no lo pases: corregilo o avisá.

Excepción: si cambió el exportador de PCF, dejá el pull request abierto hasta que el dueño confirme que Plant 3D importó bien el archivo.
