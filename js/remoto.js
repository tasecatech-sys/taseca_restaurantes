/* ==========================================================================
   NASCAR · remoto.js
   Conexión con la base de datos PostgreSQL a través de PostgREST.
   Fase 1: pedidos, cocina, pagos. Fase 2 · bloque 1: carta y menú del día.

   CÓMO FUNCIONA
     La aplicación entera habla con NASCAR.Store y espera respuestas
     inmediatas. Este archivo no cambia eso: al cargar la página trae de
     PostgREST lo que la fase 1 necesita, lo deja en la MEMORIA del Store
     con la misma forma que siempre tuvo, y reemplaza las operaciones de
     pedidos por llamadas a la base.

       lectura    → datos ya cargados en memoria (se refrescan solos)
       escritura  → POST /rpc/... ; la base valida, guarda y responde

     Lo que viene del servidor NUNCA se escribe en localStorage: los datos
     del modo local de este navegador quedan intactos.

   PUENTE DE LA FASE 1
     Las escrituras usan XMLHttpRequest síncrono para que las pantallas no
     tengan que cambiar. Contra un servidor local es instantáneo; en la fase
     2 las pantallas pasan a asíncrono y esto desaparece.

   MODO
     · Por defecto se usa la base si la página se sirve por http(s).
     · Abierto como archivo (nascar-movil.html) siempre es local.
     · ?backend=local  fuerza el modo local  ·  ?backend=postgrest  la base
   ========================================================================== */

window.NASCAR = window.NASCAR || {};

NASCAR.BACKEND = Object.assign(
  {
    modo: 'postgrest',
    // Mismo equipo que sirve la página: funciona igual desde el celular por Wi-Fi.
    // js/backend.js lo cambia cuando la página se sirve desde internet.
    url: location.protocol + '//' + (location.hostname || 'localhost') + ':3000',
    apikey: '',    // sólo Supabase (clave pública del proyecto)
    esquema: '',   // sólo Supabase: el esquema que se consulta ("rest")
    /* De qué empresa es esta visita. La resuelve js/backend.js (subdominio
       o ?empresa=). Ninguna empresa está escrita a la fuerza aquí. */
    empresa: '',
    refrescoPedidosMs: 8000,     // sólo trae lo que cambió (ver refrescarPedidos)
    refrescoCatalogoMs: 300000,  // carta y menú: cada 5 minutos
  },
  NASCAR.BACKEND || {}
);

NASCAR.Remoto = (function () {
  'use strict';

  const S = NASCAR.Store;
  const CFG = NASCAR.BACKEND;

  const parametro = new URLSearchParams(location.search).get('backend');
  const activo =
    location.protocol !== 'file:' &&
    (parametro ? parametro === 'postgrest' : CFG.modo === 'postgrest');

  /* Secciones que en la fase 1 siguen en localStorage y dependen de datos
     que ahora vienen de la base (ids de unidades, carta…): mezclarlas
     daría resultados falsos, así que en modo base de datos no se muestran. */
  // Fase 2 completa: ya no queda ninguna sección fuera de la base de datos
  const PERMISOS_FASE_2 = [];

  const CLAVES = [
    'sucursales', 'unidadActiva', 'categorias', 'cartaV2', 'menusDia', 'dia', 'pedidos', 'usuarios',
    'stock', 'cierres', 'entradas', 'despieces', 'gastos', 'bases', 'empresas', 'config', 'empresaActual',
  ];

  // taseca-admin.html, o /taseca a secas (sin empresa detrás)
  const PAGINA_PLATAFORMA = /taseca-admin/i.test(location.pathname) || /^\/taseca\/?$/i.test(location.pathname);

  /* Qué empresa se carga: la que administra el SuperAdmin, la del usuario
     conectado, la de la dirección (?empresa=…) o la de la instalación. */
  function codigoEmpresa() {
    const s = S.getSesion();
    // El panel de Taseca siempre abre fuera de cualquier empresa (ver taseca-admin.js)
    if (s && s.scope === 'platform' && s.empresaContext && !PAGINA_PLATAFORMA) return s.empresaContext;
    if (s && s.scope !== 'platform' && s.empresaId) return s.empresaId;
    /* Sin respaldo a propósito: si la dirección no dice de qué empresa es,
       la página lo pide. js/backend.js ya aplica la empresa instalada
       cuando se trabaja desde el equipo del negocio. */
    return new URLSearchParams(location.search).get('empresa') || CFG.empresa || '';
  }

  let empresa = null; // { empresa_id, codigo, ... }
  let caido = false;
  const comprobantesPendientes = {}; // pedidoId -> { dataUrl, nombreArchivo }
  const seguidos = {};               // código -> true (seguimiento sin sesión)

  /* Estados en los que un pedido ya no se mueve. Se dejan de refrescar:
     preguntar cada 8 segundos por algo que no va a cambiar es red y dinero
     tirados (ver COSTOS_SUPABASE.md). */
  const TERMINADOS = ['entregado', 'cancelado', 'anulado'];

  /* =====================================================================
     HTTP
     ===================================================================== */
  function token() {
    const s = S.getSesion();
    return s && s.token ? s.token : null;
  }

  /* La base dijo «no autorizado»: la sesión ya no sirve (dura 12 horas).
     Se borra y, si había alguien adentro, el panel lo avisa y pide entrar
     (auth.js). Antes quedaba la pantalla abierta sin sesión: la carta se
     refrescaba como la del público -sin lo «solo personal», como la
     gaseosa 350- y los botones decían «Tu perfil (—) no tiene permiso». */
  function perderSesion() {
    const habia = !!token();
    S.establecerSesion(null);
    if (habia && NASCAR.Auth && NASCAR.Auth.avisarSesionVencida) setTimeout(NASCAR.Auth.avisarSesionVencida, 0);
  }

  function mensajeDeError(xhr) {
    if (xhr.status === 0) return 'No hay conexión con la base de datos. ¿Está encendido PostgREST?';
    if (xhr.status === 401) {
      perderSesion();
      return 'Tu sesión venció. Vuelve a entrar.';
    }
    try {
      const e = JSON.parse(xhr.responseText);
      return e.message || e.hint || 'La base de datos rechazó la operación.';
    } catch (err) {
      return 'La base de datos respondió con un error (' + xhr.status + ').';
    }
  }

  /* Cabeceras que necesita el servidor, además del token de la sesión:

       apikey   → sólo el Data API de Supabase, que lo exige en su portería.
                  Es una clave PÚBLICA, pensada para ir en el navegador: no
                  da acceso por sí sola, los permisos siguen saliendo del
                  token y de los roles de la base.
       Profile  → el esquema que se consulta ("rest"). PostgREST propio ya
                  publica sólo ese esquema; Supabase publica varios y hay
                  que decírselo en cada petición. */
  function cabeceras(metodo) {
    const h = { Accept: 'application/json' };
    if (CFG.apikey) h.apikey = CFG.apikey;
    if (CFG.esquema) {
      h[metodo === 'GET' ? 'Accept-Profile' : 'Content-Profile'] = CFG.esquema;
    }
    return h;
  }

  /* Petición síncrona (ver PUENTE DE LA FASE 1 arriba). */
  function pedir(metodo, ruta, cuerpo, conSesion) {
    const x = new XMLHttpRequest();
    x.open(metodo, CFG.url + ruta, false);
    const h = cabeceras(metodo);
    Object.keys(h).forEach((k) => x.setRequestHeader(k, h[k]));
    if (cuerpo !== undefined) x.setRequestHeader('Content-Type', 'application/json');
    const t = conSesion === false ? null : token();
    if (t) x.setRequestHeader('Authorization', 'Bearer ' + t);
    try {
      x.send(cuerpo === undefined ? null : JSON.stringify(cuerpo));
    } catch (e) {
      throw new Error('No hay conexión con la base de datos. ¿Está encendido PostgREST?');
    }
    if (x.status < 200 || x.status >= 300) throw new Error(mensajeDeError(x));
    return x.responseText ? JSON.parse(x.responseText) : null;
  }

  /* (69) LOS COMPROBANTES VAN A STORAGE, NO A LA BASE.
     Síncrono como el resto del puente: reportarPago lo espera. Si algo
     falla, quien llama manda la imagen como antes (dentro de la base): el
     comprobante del cliente nunca se pierde. */
  function baseStorage() {
    const b = String(CFG.url || '').replace(/\/rest\/v1\/?$/, '/storage/v1');
    return b === CFG.url ? '' : b;
  }

  function blobDeDataUrl(dataUrl) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/.exec(String(dataUrl || ''));
    if (!m) return null;
    const bin = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: m[1] || 'image/jpeg' });
  }

  // Devuelve «storage:<ruta>» para reportar_pago, o null si no hay Storage
  function subirComprobante(codigo, dataUrl) {
    const base = baseStorage();
    const blob = blobDeDataUrl(dataUrl);
    if (!base || !blob) return null;
    // El permiso de un solo uso: la base dice a qué ruta (69)
    const prep = rpc('preparar_comprobante', { p_codigo: codigo, p_empresa: CFG.empresa }, false);
    const x = new XMLHttpRequest();
    x.open('POST', base + '/object/comprobantes/' + encodeURI(prep.ruta), false);
    if (CFG.apikey) x.setRequestHeader('apikey', CFG.apikey);
    x.setRequestHeader('Content-Type', blob.type);
    x.send(blob);
    if (x.status < 200 || x.status >= 300) throw new Error('Storage respondió ' + x.status);
    return 'storage:' + prep.ruta;
  }

  // La caja ve el comprobante con un enlace firmado de 10 minutos
  function enlaceComprobante(ruta) {
    const base = baseStorage();
    if (!base) throw new Error('Este comprobante está en Supabase Storage.');
    const x = new XMLHttpRequest();
    x.open('POST', base + '/object/sign/comprobantes/' + encodeURI(ruta), false);
    if (CFG.apikey) x.setRequestHeader('apikey', CFG.apikey);
    if (token()) x.setRequestHeader('Authorization', 'Bearer ' + token());
    x.setRequestHeader('Content-Type', 'application/json');
    x.send(JSON.stringify({ expiresIn: 600 }));
    if (x.status < 200 || x.status >= 300)
      throw new Error('No se pudo abrir el comprobante (' + x.status + ').');
    const r = JSON.parse(x.responseText || '{}');
    const firmado = r.signedURL || r.signedUrl || '';
    return /^https?:/.test(firmado) ? firmado : base + firmado;
  }

  const obtener = (ruta, conSesion) => pedir('GET', ruta, undefined, conSesion);
  const rpc = (fn, params, conSesion) => pedir('POST', '/rpc/' + fn, params || {}, conSesion);

  /* Una función de la base sin congelar la pantalla (la estación de
     comandas pregunta cada pocos segundos). */
  function rpcAsync(fn, params) {
    const h = cabeceras('POST');
    h['Content-Type'] = 'application/json';
    const t = token();
    if (t) h.Authorization = 'Bearer ' + t;
    return fetch(CFG.url + '/rpc/' + fn, { method: 'POST', headers: h, body: JSON.stringify(params || {}) })
      .then(function (r) {
        if (r.status === 401) throw new Error('sesión vencida');
        return r.text().then(function (txt) {
          const datos = txt ? JSON.parse(txt) : null;
          if (!r.ok) throw new Error((datos && datos.message) || 'HTTP ' + r.status);
          return datos;
        });
      });
  }

  /* Petición asíncrona para los refrescos en segundo plano. */
  function obtenerAsync(ruta) {
    const h = cabeceras('GET');
    const t = token();
    if (t) h.Authorization = 'Bearer ' + t;
    return fetch(CFG.url + ruta, { headers: h }).then(function (r) {
      if (r.status === 401) {
        perderSesion();
        throw new Error('sesión vencida');
      }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  /* =====================================================================
     DE LA BASE A LA FORMA QUE USA LA APLICACIÓN
     Los ids llevan prefijo (p12, c3, m5, d8…) para que nunca se confundan
     con los del modo local.
     ===================================================================== */
  const n = (v) => (v === null || v === undefined ? 0 : Number(v));

  function aUnidad(u) {
    return {
      id: u.unidad_id,
      empresaId: u.empresa_codigo,
      nombre: u.nombre,
      corto: u.nombre_corto,
      direccion: u.direccion || '',
      ciudad: u.ciudad || '',
      telefono: u.telefono || '',
      whatsapp: u.whatsapp || '',
      horario: u.horario || '',
      mapa: u.mapa_url || '',
      mesas: n(u.mesas),
      tipoNegocio: u.tipo_negocio,
      color: u.color || 'azul',
      zonas: (u.zonas || []).map((z) => ({ id: z.zona_id, nombre: z.nombre, costo: n(z.costo), min: n(z.pedido_minimo) })),
      activa: u.activa,
      // La cocina trabaja con comanda impresa (migración 52)
      comandaImpresa: u.comanda_impresa === true,
      // Impresora con cajón monedero en la caja (migración 54)
      cajonMonedero: u.cajon_monedero === true,
      // Numeración propia de la sede: su prefijo (S2 → S2-00001). Vacío: la de la empresa (migración 62)
      prefijoFactura: u.prefijo_factura || '',
      // Recibe domicilios por la página pública (migración 57; sin la columna, sí)
      domicilioActivo: u.domicilio_activo !== false,
      // Pedido mínimo del domicilio, uno por sede (migración 71)
      pedidoMinimo: n(u.pedido_minimo_domicilio),
      // Guarda en bodega: las compras entran a bodega y se sacan para vender (migración 75)
      usaBodega: u.usa_bodega === true,
      // Lo propio de la sede en cada método de pago (migración 65)
      metodosPago: (u.metodos_pago || []).map((x) => ({
        id: x.metodo, activo: x.activo !== false, cuenta: x.cuenta || '', titular: x.titular || '',
      })),
      branding: {
        logo: (logos[u.unidad_id] && logos[u.unidad_id].imagen) || u.logo_url || '',
        color: u.color_marca || '',
      },
      creado: u.creado_en,
    };
  }

  /* Usuarios: sin PIN (la base lo guarda cifrado y nunca lo devuelve).
     La aplicación maneja UNA unidad asignada; en la base pueden ser varias. */
  function aUsuario(u) {
    const unidades = u.unidades || [];
    return {
      id: u.usuario_id,
      // En el panel de Taseca no hay empresa cargada: cada usuario trae la suya
      empresaId: empresa ? empresa.codigo : (u.empresa_codigo || ''),
      nombre: u.nombre,
      usuario: u.usuario,
      pin: '',
      rol: u.rol,
      sucursalId: unidades.length === 1 ? unidades[0] : null,
      unidades: unidades,
      activo: u.activo,
      scope: 'empresa',
    };
  }

  function aCategoria(c) {
    return {
      id: 'c' + c.categoria_id,
      empresaId: empresa.codigo,
      nombre: c.nombre,
      icono: c.icono || '🍽️',
      orden: n(c.orden),
      activa: c.activa,
      sucursales: c.unidades || [],
    };
  }

  function aProducto(p) {
    const unidades = p.unidades || [];
    return {
      id: 'p' + p.producto_id,
      empresaId: empresa.codigo,
      codigo: p.codigo,
      cat: 'c' + p.categoria_id,
      nombre: p.nombre,
      desc: p.descripcion || '',
      precio: n(p.precio),
      tag: p.etiqueta || '',
      orden: n(p.orden),
      activo: p.activo,
      agotado: unidades.some((u) => u.agotado),
      sucursales: unidades.map((u) => u.unidad_id),
      imagen: p.imagen_url || '',
      requierePreparacion: p.requiere_preparacion !== false,
      soloPersonal: p.solo_personal === true,
      maximo: n(p.maximo_por_pedido), // (71) tope por pedido; 0 = sin tope
      // (58) Lo que se elige al venderlo: la gaseosa del combo
      cambios: (p.cambios || []).map((c) => ({
        de: c.de,
        grupo: c.grupo,
        // (59) Lo que cuesta de más elegirla (la base cobra lo mismo)
        opciones: (c.opciones || []).map((o) => ({ id: o.id, nombre: o.nombre, extra: n(o.extra) })),
      })),
    };
  }

  function aMenu(m) {
    return {
      id: 'm' + m.menu_dia_id,
      empresaId: empresa.codigo,
      sucursalId: m.unidad_id,
      fecha: m.fecha,
      tipo: m.tipo,
      pideAcompanamientos: !!m.pide_acompanamientos,
      armado: {
        nombre: m.nombre || 'Menú del día',
        descripcion: m.descripcion || '',
        precio: n(m.precio),
        disponible: m.disponible,
        vendidos: 0,
        categorias: (m.categorias || []).map((c) => ({
          id: 'mc' + c.categoria_id,
          nombre: c.nombre,
          icono: c.icono || '',
          orden: n(c.orden),
          obligatoria: c.obligatoria,
          maxSeleccion: n(c.max_seleccion) || 1,
          activa: c.activa,
          opciones: (c.opciones || []).map((o) => ({ id: 'mo' + o.opcion_id, nombre: o.nombre, activa: o.activa, orden: n(o.orden) })),
        })),
      },
      publico: { titulo: m.titulo_fecha || '', mensaje: m.mensaje_fecha || '' },
    };
  }

  function aPlatos(m) {
    return (m.platos || []).map((p) => ({
      id: 'd' + p.plato_dia_id,
      empresaId: empresa.codigo,
      sucursalId: m.unidad_id,
      fecha: m.fecha,
      nombre: p.nombre,
      desc: p.descripcion || '',
      emoji: p.emoji || '',
      imagen: p.imagen || '',
      precio: n(p.precio),
      cupos: p.cupos === null ? null : n(p.cupos),
      vendidos: n(p.vendidos),
      disponible: p.disponible,
      orden: n(p.orden),
      sopa: p.sopa || '',
      principio: p.principio || '',
      proteina: p.proteina || '',
      bebida: p.bebida || '',
    }));
  }

  /* El texto de la unidad es, en la app, un "menú" con fecha '*'. */
  function aTextoUnidad(t) {
    return {
      id: 'mt' + t.unidad_id,
      empresaId: empresa.codigo,
      sucursalId: t.unidad_id,
      fecha: '*',
      tipo: 'texto',
      publico: { titulo: t.titulo || '', mensaje: t.mensaje || '' },
    };
  }

  function refDeItem(i) {
    if (i.origen === 'carta') return 'p' + i.producto_id;
    if (i.origen === 'chef' || i.origen === 'dia') {
      const base = 'd' + i.plato_dia_id;
      const ops = (i.opciones || []).map((o) => 'mo' + o).sort();
      return ops.length ? base + ':' + ops.join('.') : base;
    }
    return 'armado:m' + i.menu_dia_id + ':' + (i.opciones || []).map((o) => 'mo' + o).sort().join('.');
  }

  function fechaLocal(ts) {
    const d = new Date(ts);
    return isNaN(d) ? ts : S.aISO(d);
  }

  function aPedido(p) {
    if (!p) return null;
    return {
      id: 'o' + p.pedido_id,
      idBase: p.pedido_id,
      empresaId: p.empresa_codigo,
      codigo: p.codigo,
      tipo: p.tipo,
      sucursalId: p.unidad_id,
      sucursalNombre: p.unidad,
      mesa: p.mesa,
      usuarioId: p.tomado_por_id || null,
      usuarioNombre: p.tomado_por || null,
      // Quién llevó el domicilio: a él se le cobra el efectivo (migración 51)
      domiciliarioId: p.domiciliario_id || null,
      domiciliario: p.domiciliario || null,
      cliente: {
        nombre: p.cliente || '',
        telefono: p.cliente_telefono || '',
        direccion: p.direccion_entrega || '',
        zona: p.zona || '',
        notas: p.indicaciones || '',
        pagaCon: p.paga_con === null || p.paga_con === undefined ? '' : n(p.paga_con),
      },
      items: (p.items || []).map((i) => ({
        // El id del renglón: con él se dice cuál se dio de baja al anular
        itemId: i.pedido_item_id,
        refId: refDeItem(i),
        nombre: i.nombre,
        precio: n(i.precio_unitario),
        cantidad: n(i.cantidad),
        notas: i.notas || '',
        origen: i.origen === 'chef' ? 'dia' : i.origen,
        detalle: i.detalle || undefined,
      })),
      subtotal: n(p.subtotal),
      domicilio: n(p.costo_domicilio),
      recargo: n(p.recargo_pago),
      total: n(p.total),
      metodoPago: p.metodo_pago,
      // Las partes de un pago dividido (migración 56); vacío si no se dividió
      pagos: (p.pagos || []).map((x) => ({
        metodo: x.metodo, base: n(x.base), recargo: n(x.recargo), valor: n(x.valor),
      })),
      estadoPago: p.estado_pago,
      comprobante: p.referencia_pago || '',
      tieneComprobante: !!p.tiene_comprobante,
      estado: p.estado,
      motivoCancelacion: p.motivo_cancelacion || '',
      fecha: fechaLocal(p.creado_en),
      fechaOperativa: p.fecha_operativa,
      creado: p.creado_en,
      actualizado: p.actualizado_en,
      historial: (p.historial || []).map((h) => ({ ts: h.ts, texto: h.texto })),
      anulacion: p.anulacion
        ? {
            motivo: p.anulacion.motivo,
            jornadaOriginal: p.anulacion.jornada_original,
            jornadaRetorno: p.anulacion.jornada_retorno,
            diferido: p.anulacion.diferido,
            ts: p.anulacion.creado_en,
          }
        : undefined,
    };
  }

  /* De la aplicación a la base: el ítem del carrito a la línea del pedido. */
  function aLineaBase(it) {
    const ref = String(it.refId || '');
    /* Entre 1 y 99, como en el modo local. `Number(x) || 1` dejaba pasar
       los NEGATIVOS -son «verdaderos» para JavaScript- y con ellos una
       comanda de -3 pechugas y un subtotal en contra. */
    const linea = { cantidad: Math.min(99, Math.max(1, Math.round(Number(it.cantidad) || 1))) };
    /* 200 es lo que aguanta core.pedido_items.notas. Sin recortar aquí la
       base no «corta» el texto: rechaza el pedido entero con un «value too
       long for type character varying(200)» que el cliente no entiende. */
    if (it.notas) linea.notas = S.recortar(it.notas, S.TOPES.notaItem);

    if (it.origen === 'armado' || ref.indexOf('armado:') === 0) {
      const partes = ref.split(':'); // armado:m12:mo3.mo7
      linea.menu_dia_id = Number(String(partes[1]).replace(/^m/, ''));
      linea.opciones = (partes[2] || '').split('.').filter(Boolean).map((o) => Number(o.replace(/^mo/, '')));
    } else if (it.origen === 'dia' || /^d\d+(:|$)/.test(ref)) {
      const partes = ref.split(':'); // 'd5'  ó  'd5:mo3.mo7' (chef con acompañamientos)
      linea.plato_dia_id = Number(String(partes[0]).replace(/^d/, ''));
      if (partes[1]) {
        linea.opciones = partes[1].split('.').filter(Boolean).map((o) => Number(o.replace(/^mo/, '')));
      }
    } else if (/^p\d+$/.test(ref)) {
      linea.producto_id = Number(ref.slice(1));
      // (58) La gaseosa elegida del combo: [{ de, a }] con ids de insumo
      if (Array.isArray(it.cambios) && it.cambios.length) {
        linea.cambios = it.cambios.map((c) => ({ de: Number(c.de), a: Number(c.a) }));
      }
    } else {
      throw new Error('"' + it.nombre + '" es de la carta local de este navegador y no existe en la base de datos. Vacía el pedido y vuelve a agregarlo.');
    }
    return linea;
  }

  /* =====================================================================
     CARGA Y REFRESCO
     ===================================================================== */
  /* Los logos pesan (hasta ~150 KB): no vienen en /unidades. Se piden
     aparte, y sólo los que cambiaron desde la última vez (logo_version). */
  const logos = {}; // unidad_id -> { version, imagen }

  function cargarLogos(unidades) {
    unidades.forEach(function (u) {
      if (!u.logo_version) delete logos[u.unidad_id];
    });
    const faltan = unidades
      .filter((u) => u.logo_version && (!logos[u.unidad_id] || logos[u.unidad_id].version !== u.logo_version))
      .map((u) => u.unidad_id);
    if (!faltan.length) return;
    obtener('/logos_unidad?unidad_id=in.(' + faltan.join(',') + ')', false).forEach(function (l) {
      logos[l.unidad_id] = { version: l.logo_version, imagen: l.imagen };
    });
  }

  /* =====================================================================
     LA EMPRESA (fase 2 · bloque 5): ficha, módulos, tema y configuración
     vienen de la base. El logo y el ícono, aparte y sólo si cambiaron.
     ===================================================================== */
  const imagenesEmpresa = {}; // empresa_id -> { version, logo, favicon }

  function cargarImagenesEmpresa(filas) {
    const faltan = filas
      .filter((e) => e.imagenes_version && (!imagenesEmpresa[e.empresa_id] || imagenesEmpresa[e.empresa_id].version !== e.imagenes_version))
      .map((e) => e.empresa_id);
    filas.forEach((e) => { if (!e.imagenes_version) delete imagenesEmpresa[e.empresa_id]; });
    if (!faltan.length) return;
    obtener('/empresa_imagenes?empresa_id=in.(' + faltan.join(',') + ')', false).forEach(function (i) {
      imagenesEmpresa[i.empresa_id] = { version: i.imagenes_version, logo: i.logo || '', favicon: i.favicon || '' };
    });
  }

  function aEmpresa(e) {
    const img = imagenesEmpresa[e.empresa_id] || {};
    return {
      id: e.codigo,
      idBase: e.empresa_id,
      nombre: e.nombre_comercial,
      razonSocial: e.razon_social || '',
      nit: e.nit || '',
      telefono: e.telefono || '',
      whatsapp: e.whatsapp || '',
      email: e.email || '',
      activa: e.estado ? e.estado === 'activa' : true,
      creada: e.creado_en,
      plantilla: e.plantilla || '',
      modulos: e.modulos || {},
      theme: {
        logo: img.logo || '',
        favicon: img.favicon || '',
        logoTexto: e.logo_texto || '',
        logoAcento: e.logo_acento || '',
        primary: e.color_primario || '',
        secondary: e.color_secundario || '',
        accent: e.color_acento || '',
        background: e.color_fondo || '',
        fontFamily: e.tipografia || '',
        patron: e.patron || '',
        // Claro u oscuro (31_modo_claro.sql); sin dato, oscuro
        modo: e.modo === 'claro' ? 'claro' : 'oscuro',
        iniciales: e.iniciales || '',
        lema: e.lema || '',
      },
      unidades: n(e.n_unidades),
      usuarios: n(e.n_usuarios),
    };
  }

  function aConfig(e) {
    const cuentas = e.cuentas || [];
    const cuenta = (entidad) => cuentas.find((c) => String(c.entidad).toLowerCase() === entidad);
    const numero = (entidad) => (cuenta(entidad) ? cuenta(entidad).numero : '');
    return {
      marca: e.nombre_comercial,
      eslogan: e.eslogan || '',
      descripcion: e.descripcion || '',
      pinAdmin: '', // con la base de datos no hay PIN general: cada quien entra con el suyo
      contacto: {
        telefono: e.telefono || '',
        whatsapp: e.whatsapp || '',
        email: e.email || '',
        direccion: e.direccion || '',
        horarioGeneral: e.horario_general || '',
      },
      pago: {
        nit: e.nit || '',
        nequi: numero('nequi'),
        daviplata: numero('daviplata'),
        breb: numero('bre-b'),
        bancolombia: numero('bancolombia'),
        titular: cuentas.length ? cuentas[0].titular || '' : '',
      },
      metodosPago: (e.metodos_pago || []).map((m) => ({
        id: m.codigo, nombre: m.nombre, descripcion: m.descripcion || '', activo: m.activo,
        // Lo que se le cobra al cliente por pagar así (30_recargo_por_metodo.sql)
        recargo: Number(m.recargo) || 0,
        recargoTipo: m.recargo_tipo === 'porcentaje' ? 'porcentaje' : 'fijo',
      })),
      redes: { instagram: e.instagram_url || '', facebook: e.facebook_url || '' },
      tiempos: { mesa: e.tiempo_mesa || '', domicilio: e.tiempo_domicilio || '' },
      horaCorteOperativa: n(e.hora_corte_operativa),
      maximosActivos: e.maximos_activos === true, // (71)
      entregaAutomatica: e.entrega_automatica === true, // (73)
    };
  }

  /* Lo que devolvió rest.arranque, a la espera de que cada cargador tome su
     parte. Se toma UNA vez: si después hay que recargar usuarios o pedidos
     -al guardar un usuario, por ejemplo- se vuelve a preguntar a la base,
     que para eso cambió. */
  let arranque = null;

  function delArranque(clave) {
    if (!arranque) return null;
    const v = arranque[clave];
    arranque[clave] = undefined;
    return v === undefined ? null : v;
  }

  function cargarCatalogo() {
    const codigo = codigoEmpresa();
    if (!codigo) {
      throw new Error(
        'Falta decir de qué negocio es esta página. Entra por su dirección: ' +
        '/nascar/panel, o nascar.taseca.tech si ya tiene su propio subdominio.'
      );
    }
    /* Todo el arranque en un viaje. Con sesión vienen además los usuarios y
       los pedidos del día; si el token ya no sirve, se repite sin él y el
       catálogo entra igual -de la sesión se encarga cargarDatosDeSesion()-. */
    const conToken = !!token();
    try {
      arranque = rpc('arranque', { p_empresa: codigo });
    } catch (err) {
      /* Sólo se repite sin sesión cuando la sesión ya no sirve (el 401 la
         borra). Con la sesión viva, un tropiezo de la red NO se tapa con
         la carta del público, que no trae lo «solo personal»: el mostrador
         perdía la gaseosa 350 hasta el siguiente refresco. Se queda la
         carta que ya había y se reintenta en el próximo ciclo. */
      if (!conToken || token()) throw err;
      arranque = rpc('arranque', { p_empresa: codigo }, false);
    }

    empresa = arranque.empresa;
    if (!empresa) throw new Error('La empresa "' + codigo + '" no existe en la base de datos o está desactivada.');
    cargarImagenesEmpresa([empresa]);

    const unidades = delArranque('unidades') || [];
    cargarLogos(unidades);
    const categorias = delArranque('categorias') || [];
    const carta = delArranque('carta') || [];
    const menus = delArranque('menus_dia') || [];
    const textos = delArranque('textos_menu') || [];

    const config = {};
    config[empresa.codigo] = aConfig(empresa);
    const datos = { config: config, empresaActual: empresa.codigo };
    // El panel de Taseca tiene su propia lista (todas las empresas): no se pisa
    if (!PAGINA_PLATAFORMA || !esPlataformaConectada()) datos.empresas = [aEmpresa(empresa)];

    S.cargarRemoto(Object.assign(datos, {
      sucursales: unidades.map(aUnidad),
      categorias: categorias.map(aCategoria),
      cartaV2: carta.map(aProducto),
      menusDia: menus.map(aMenu).concat(textos.map(aTextoUnidad)),
      dia: [].concat.apply([], menus.map(aPlatos)),
    }));
  }

  function esPlataformaConectada() {
    const s = S.getSesion();
    return !!(s && s.scope === 'platform' && s.token);
  }

  /* SuperAdmin sin empresa elegida (o en el panel de Taseca): no hay pedidos,
     stock ni caja que refrescar, así que no se gasta red preguntando. */
  function sinOperacion() {
    const s = S.getSesion();
    return !!(s && s.scope === 'platform' && (!s.empresaContext || PAGINA_PLATAFORMA));
  }

  /* Panel de Taseca: todas las empresas (activas o no) y sus usuarios. */
  function cargarPlataforma() {
    if (!PAGINA_PLATAFORMA || !esPlataformaConectada()) return;
    const empresas = obtener('/plataforma_empresas?order=nombre_comercial');
    const usuarios = obtener('/plataforma_usuarios?order=nombre');
    cargarImagenesEmpresa(empresas);
    const config = {};
    empresas.forEach((e) => (config[e.codigo] = aConfig(e)));
    S.cargarRemoto({
      empresas: empresas.map(aEmpresa),
      config: config,
      usuarios: usuarios.map((u) => Object.assign(aUsuario(u), { empresaId: u.empresa_codigo })),
    });
  }

  /* COSTO DE RED (medido con 260 pedidos/día, ver COSTOS_SUPABASE.md):
       31 días completos  ≈ 14 MB  ·  hoy y ayer ≈ 5 MB  ·  sólo cambios ≈ 0 KB
     Por eso el panel abre con hoy y ayer, refresca SÓLO lo que cambió y
     baja el historial una vez, cuando alguien entra a Ventas. */
  let marca = null;              // actualizado_en más reciente que ya tenemos
  let historialCargado = false;

  function ayer() {
    const d = new Date(String(empresa.jornada_actual) + 'T12:00:00');
    d.setDate(d.getDate() - 1);
    return S.aISO(d);
  }

  function anotarMarca(filas) {
    filas.forEach(function (f) {
      const a = f.pedido ? f.pedido.actualizado_en : f.actualizado_en;
      if (a && (!marca || a > marca)) marca = a;
    });
  }

  function mezclarPedidos(filas) {
    if (!filas.length) return;
    const lista = S.leerRemoto('pedidos', []);
    filas.forEach(function (f) {
      const p = aPedido(f.pedido);
      const i = lista.findIndex((x) => x.id === p.id);
      if (i >= 0) lista[i] = p;
      else lista.push(p);
    });
    S.cargarRemoto({ pedidos: lista });
  }

  function cargarPedidos() {
    marca = null;
    historialCargado = false;
    if (!token()) {
      S.cargarRemoto({ pedidos: [] });
      return;
    }
    const traidos = delArranque('pedidos');
    const filas = traidos || obtener('/pedidos?select=pedido&fecha_operativa=gte.' + ayer() + '&order=pedido_id.desc');
    S.cargarRemoto({ pedidos: filas.map((f) => aPedido(f.pedido)) });
    anotarMarca(filas);
    if (!marca) {
      /* Nada reciente: la marca es el último cambio de los 31 días, sin bajar
         sus pedidos. El arranque ya la trae calculada. */
      const deArranque = delArranque('marca_pedidos');
      if (traidos) marca = deArranque || null;
      else anotarMarca(obtener('/pedidos?select=actualizado_en&order=actualizado_en.desc&limit=1'));
    }
  }

  /* Usuarios de la empresa: la base sólo los devuelve a quien puede
     administrarlos (a los demás, lista vacía). Pocos KB; no se refrescan
     solos, sólo al entrar y después de guardar. */
  function cargarUsuarios() {
    if (!token()) {
      S.cargarRemoto({ usuarios: [] });
      return;
    }
    const traidos = delArranque('usuarios');
    S.cargarRemoto({ usuarios: (traidos || obtener('/usuarios?order=nombre')).map(aUsuario) });
  }

  /* Los domiciliarios (nombre y sedes): los necesita caja para asignarlos
     y cobrarles, aunque no tenga permiso de ver usuarios. */
  let domiciliarios = [];
  function cargarDomiciliarios() {
    if (!token()) {
      domiciliarios = [];
      return;
    }
    try {
      domiciliarios = obtener('/domiciliarios?order=nombre').map((d) => ({
        id: d.usuario_id, nombre: d.nombre, unidades: (d.unidades || []).map(Number),
      }));
    } catch (e) {
      domiciliarios = []; // sin permiso o base sin la migración 51: la pantalla dice que no hay
    }
  }

  /* El historial de 31 días, una sola vez y sin bloquear la pantalla. */
  function asegurarHistorial() {
    if (!activo || caido || historialCargado || !token()) return;
    historialCargado = true;
    obtenerAsync('/pedidos?select=pedido&fecha_operativa=lt.' + ayer() + '&order=pedido_id.desc')
      .then(mezclarPedidos)
      .catch(function () {
        historialCargado = false;
      });
  }

  /* Reemplaza o agrega un pedido en memoria. */
  function ponerPedido(p) {
    const lista = S.leerRemoto('pedidos', []);
    const i = lista.findIndex((x) => x.id === p.id);
    if (i >= 0) lista[i] = p;
    else lista.push(p);
    S.cargarRemoto({ pedidos: lista });
    return p;
  }

  function buscarEnMemoria(pedidoId) {
    return S.leerRemoto('pedidos', []).find((p) => p.id === pedidoId) || null;
  }

  function idBase(pedidoId) {
    const p = buscarEnMemoria(pedidoId);
    if (p) return p.idBase;
    if (/^o\d+$/.test(String(pedidoId))) return Number(String(pedidoId).slice(1));
    throw new Error('Esa factura no existe.');
  }

  /* Con la pestaña a la vista se refresca cada 8 s. Escondida no se gasta
     red… salvo que los avisos sonoros estén activados: entonces se mira
     cada 30 s, porque de eso viven las notificaciones de cocina, mesero,
     domiciliario y caja. Como sólo se pide lo que cambió, son unos pocos
     bytes por vuelta. */
  const REFRESCO_OCULTO_MS = 30000;
  let ultimoOculto = 0;

  function refrescarPedidos() {
    if (caido) return;
    if (document.hidden) {
      const avisando = NASCAR.Avisos && NASCAR.Avisos.prefs().sonido;
      if (!avisando || Date.now() - ultimoOculto < REFRESCO_OCULTO_MS) return;
      ultimoOculto = Date.now();
    }
    if (sinOperacion()) return;
    if (token()) {
      const desde = marca ? '&actualizado_en=gt.' + encodeURIComponent(marca) : '&fecha_operativa=gte.' + ayer();
      obtenerAsync('/pedidos?select=pedido' + desde + '&order=actualizado_en.asc')
        .then(function (filas) {
          anotarMarca(filas);
          mezclarPedidos(filas);
        })
        .catch(() => {});
      return;
    }
    /* Sin sesión: sólo los pedidos que el cliente está siguiendo.

       Van con las MISMAS cabeceras que el resto de peticiones. No es un
       detalle: en Supabase, sin `apikey` y sin el esquema, la respuesta es
       401, aquí se descartaba en silencio y el cliente se quedaba mirando un
       estado viejo hasta que volvía a consultar a mano. */
    Object.keys(seguidos).forEach(function (codigo) {
      const h = cabeceras('POST');
      h['Content-Type'] = 'application/json';
      fetch(CFG.url + '/rpc/seguimiento', {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ p_codigo: codigo, p_empresa: CFG.empresa }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then(function (json) {
          if (!json) return;
          const nuevo = aPedido(json);
          const actual = buscarEnMemoria(nuevo.id);
          /* El seguimiento no devuelve los datos del cliente (son suyos, no
             viajan sin sesión): se conserva lo que el navegador ya sabía. */
          if (actual) nuevo.cliente = actual.cliente;
          if (!actual || actual.actualizado !== nuevo.actualizado) ponerPedido(nuevo);
          // Un pedido terminado ya no cambia: se deja de preguntar por él
          if (TERMINADOS.indexOf(nuevo.estado) >= 0) delete seguidos[codigo];
        })
        .catch(() => {});
    });
  }

  function refrescarCatalogo() {
    if (caido || document.hidden) return;
    try {
      cargarCatalogo();
    } catch (e) {
      /* se reintenta en el siguiente ciclo */
    }
    refrescarInventario();
    refrescarCaja();
  }

  /* =====================================================================
     OPERACIONES QUE PASAN A LA BASE
     ===================================================================== */
  const operaciones = {
    login: function (usuario, pin) {
      if (pin === undefined) return false; // el ingreso sólo con PIN es del modo local
      const r = rpc('login', { p_usuario: usuario, p_pin: pin }, false);
      if (!r) return false;
      /* La cuenta está en espera por demasiados PIN errados (migración 41).
         No es una sesión: se devuelve el aviso como texto para que la
         pantalla lo muestre tal cual en vez del «usuario o PIN
         incorrectos» genérico. */
      if (r.bloqueado) return { bloqueado: true, mensaje: r.mensaje || 'Demasiados intentos. Espera unos minutos.' };
      if (r.alcance === 'plataforma') {
        // SuperAdmin de Taseca: no pertenece a ninguna empresa
        S.establecerSesion({
          usuarioId: r.usuario_id,
          nombre: r.nombre,
          rol: r.rol,
          scope: 'platform',
          empresaId: null,
          empresaContext: null,
          sucursalId: null,
          token: r.token,
          expira: r.expira,
        });
        cargarDatosDeSesion();
        return true;
      }
      S.establecerSesion({
        usuarioId: r.usuario_id,
        nombre: r.nombre,
        rol: r.rol,
        scope: 'empresa',
        empresaId: r.empresa_codigo,
        /* Atado a UNA unidad: el panel no deja cambiarla. Con varias, la
           sesión las lleva todas y el selector muestra sólo ésas. */
        sucursalId: r.unidades && r.unidades.length === 1 ? r.unidades[0] : null,
        unidades: (r.unidades || []).map(Number),
        token: r.token,
        expira: r.expira,
      });
      /* La carta se pide otra vez, ya con la sesión. La que cargó la
         pantalla de entrada vino sin ella, y la base no manda lo «solo
         personal» (gaseosa 350…) a quien no ha entrado: el mostrador no
         lo mostraba hasta la primera venta o el refresco de 5 minutos.
         También trae la carta de la empresa de quien entra, si es otra. */
      cargarCatalogo();
      cargarDatosDeSesion();
      return true;
    },

    logout: function () {
      S.establecerSesion(null);
      marcaInventario = null;
      marcaCaja = null;
      S.cargarRemoto({ pedidos: [], usuarios: [], stock: [], cierres: [], entradas: [], gastos: [], bases: [] });
    },

    crearPedido: function (datos) {
      const cliente = datos.cliente || {};
      const unidad = S.getSucursal(datos.sucursalId);
      const zona = unidad && cliente.zona ? (unidad.zonas || []).find((z) => z.nombre === cliente.zona) : null;

      /* Venta de mostrador cobrada en partes (migración 56): un solo viaje
         que crea la venta y la cobra; si las partes no cuadran, no queda. */
      if (datos.tipo === 'mostrador' && Array.isArray(datos.pagos) && datos.pagos.length) {
        const v = ponerPedido(aPedido(rpc('vender_con_pago_dividido', {
          p_unidad_id: Number(datos.sucursalId),
          p_items: (datos.items || []).map(aLineaBase),
          p_partes: datos.pagos.map((x) => ({ metodo: x.metodo, base: Number(x.base) || 0 })),
          p_clave: datos.clave || null,
          p_costo_domicilio: datos.domicilioAMano != null ? Math.round(Number(datos.domicilioAMano) || 0) : null, // (66)
        })));
        seguidos[v.codigo] = true;
        refrescarCatalogo();
        return v;
      }

      const r = rpc('crear_pedido', {
        p_unidad_id: Number(datos.sucursalId),
        p_tipo: datos.tipo,
        p_metodo_pago: datos.metodoPago || 'efectivo',
        p_items: (datos.items || []).map(aLineaBase),
        p_mesa: datos.tipo === 'mesa' ? String(datos.mesa) : null,
        /* Los mismos topes que las columnas de core.pedidos. Esto NO
           pasa por crearPedido() de store.js -remoto reemplaza ese
           método-, así que recortarlo allí no servía de nada aquí. */
        p_cliente_nombre: S.recortar(cliente.nombre, S.TOPES.nombre) || null,
        p_cliente_telefono: S.recortar(cliente.telefono, S.TOPES.telefono) || null,
        p_direccion: S.recortar(cliente.direccion, S.TOPES.direccion) || null,
        p_indicaciones: S.recortar(cliente.notas, S.TOPES.indicaciones) || null,
        p_zona_id: zona ? zona.id : null,
        /* Por el mismo motivo que los recortes de arriba: remoto REEMPLAZA
           crearPedido() del store, así que el tope de store.js no llega
           hasta aquí solo. Sin esto, veinte dígitos reventaban el INSERT
           y el pedido entero se perdía por un campo opcional. */
        p_paga_con: S.montoPagaCon(cliente.pagaCon) || null,
        // Si este mismo envío ya entró, la base devuelve aquel pedido
        p_clave: datos.clave || null,
        /* (66/67) El valor del domicilio escrito a mano en la caja. El portal
           nunca lo manda: su domicilio sale de la zona. */
        p_costo_domicilio: datos.domicilioAMano != null ? Math.round(Number(datos.domicilioAMano) || 0) : null,
      });
      const p = ponerPedido(aPedido(r));
      seguidos[p.codigo] = true;
      refrescarCatalogo(); // los cupos del menú del día cambiaron
      return p;
    },

    getPedidoPorCodigo: function (codigo) {
      let c = String(codigo || '').trim().toUpperCase().replace(/^#/, '');
      if (!c) return null;
      if (/^\d{1,5}$/.test(c)) c = c.padStart(5, '0');
      // Con prefijo de sede (migración 62): «s2-27» es S2-00027
      const conPrefijo = /^([A-Z0-9]{1,4})[\s-]+(\d{1,5})$/.exec(c);
      if (conPrefijo) c = conPrefijo[1] + '-' + conPrefijo[2].padStart(5, '0');
      const r = rpc('seguimiento', { p_codigo: c, p_empresa: CFG.empresa }, false);
      if (!r) return null;
      seguidos[c] = true;
      const p = aPedido(r);
      // Con sesión se conserva lo que el panel ya sabía del cliente
      const previo = buscarEnMemoria(p.id);
      if (previo) p.cliente = previo.cliente;
      return ponerPedido(p);
    },

    guardarComprobante: function (pedidoId, comprobante) {
      comprobantesPendientes[pedidoId] = comprobante;
      return true;
    },

    reportarPago: function (pedidoId, referencia) {
      const p = buscarEnMemoria(pedidoId);
      if (!p) throw new Error('Esa factura no existe.');
      const comp = comprobantesPendientes[pedidoId];
      let imagen = comp ? comp.dataUrl : null;
      if (comp) {
        try {
          imagen = subirComprobante(p.codigo, comp.dataUrl) || imagen;
        } catch (e) {
          // Storage no respondió: la foto va como antes, dentro de la base
          imagen = comp.dataUrl;
        }
      }
      const r = rpc('reportar_pago', {
        p_codigo: p.codigo,
        p_referencia: referencia || null,
        p_imagen: imagen,
        p_empresa: CFG.empresa,
      }, false);
      delete comprobantesPendientes[pedidoId];
      const nuevo = aPedido(r);
      nuevo.cliente = p.cliente;
      return ponerPedido(nuevo);
    },

    getComprobante: function (pedidoId) {
      const r = rpc('comprobante', { p_pedido_id: idBase(pedidoId) });
      if (!r) return null;
      // (69) Los nuevos están en Storage: se abren con un enlace firmado
      const url = r.imagen || (r.ruta ? enlaceComprobante(r.ruta) : null);
      return url ? { dataUrl: url, nombreArchivo: 'comprobante', pesoKB: n(r.peso_kb), subido: r.creado_en } : null;
    },

    /* =================================================================
       LA FOTO DE UN PLATO

       A Storage, no a la base: una carta son 50 o 200 productos por
       empresa, y una foto dentro de la base cuesta seis veces más y
       engorda cada copia de seguridad (ver database/COSTOS_SUPABASE.md).
       En core.productos.imagen_url queda sólo la dirección.

       La ruta la manda la política de database/27_fotos_en_storage.sql:
       el primer tramo tiene que ser el código de la empresa del token.
       Aquí no se elige, se obedece.

       Asíncrona a propósito, al revés que el resto de este archivo: subir
       una foto por una red de celular tarda, y bloquear la pantalla
       mientras tanto sería peor que esperar con un aviso.
       ================================================================= */
    subirFotoCarta: function (dataUrl, nombreArchivo) {
      const base = String(CFG.url || '').replace(/\/rest\/v1\/?$/, '/storage/v1');
      if (base === CFG.url)
        return Promise.reject(new Error(
          'Las fotos se guardan en Supabase Storage, y esta instalación no va contra Supabase.'
        ));

      const emp = S.getEmpresaActual();
      if (!emp) return Promise.reject(new Error('No hay empresa activa.'));
      if (!token()) return Promise.reject(new Error('Hay que iniciar sesión para subir una foto.'));

      const ruta = emp.id + '/' + nombreArchivo;

      return fetch(dataUrl)
        .then((r) => r.blob())
        .then(function (blob) {
          return fetch(base + '/object/carta/' + encodeURI(ruta), {
            method: 'POST',
            headers: {
              apikey: CFG.apikey || '',
              Authorization: 'Bearer ' + token(),
              'Content-Type': blob.type || 'image/jpeg',
              /* Reemplaza si ya existe: volver a subir con el mismo
                 nombre es justo como se cambia la foto de un plato. */
              'x-upsert': 'true',
              'cache-control': 'max-age=31536000',
            },
            body: blob,
          });
        })
        .then(function (r) {
          if (r.ok) return;
          return r.text().then(function (t) {
            /* El error de Storage viene en JSON y con palabras suyas. Se
               traduce lo que le puede pasar a quien está subiendo. */
            if (r.status === 403 || r.status === 401)
              throw new Error('Tu sesión no tiene permiso para subir fotos de esta empresa.');
            if (r.status === 404)
              throw new Error('Falta el bucket «carta»: ejecuta database/27_fotos_en_storage.sql.');
            if (r.status === 413)
              throw new Error('La foto pesa más de lo que admite el servidor.');
            throw new Error('Storage respondió ' + r.status + '. ' + String(t).slice(0, 160));
          });
        })
        .then(function () {
          /* La dirección pública no cambia al reemplazar el archivo, así
             que sin esto el navegador seguiría enseñando la foto vieja
             durante un año: justo lo que dice el cache-control de arriba. */
          return base + '/object/public/carta/' + encodeURI(ruta) + '?v=' + Date.now();
        });
    },

    cambiarEstado: function (pedidoId, estado) {
      if (estado === 'cancelado') return operaciones.cancelarPedido(pedidoId, 'Cancelado desde el panel');
      return ponerPedido(aPedido(rpc('cambiar_estado', { p_pedido_id: idBase(pedidoId), p_estado: estado })));
    },

    avanzarEstado: function (pedidoId, estadoEsperado) {
      /* `p_desde` es el estado que el usuario tenia en PANTALLA. La base lo
         compara con el real y se niega si alguien se adelanto: su propio
         segundo clic -el tablero se repinta entre uno y otro, asi que
         deshabilitar el boton no basta- u otra persona en otra pantalla.

         Sin el dato se llama como siempre, a la variante de un argumento. */
      return ponerPedido(aPedido(
        estadoEsperado
          ? rpc('avanzar_estado', { p_pedido_id: idBase(pedidoId), p_desde: String(estadoEsperado) })
          : rpc('avanzar_estado', { p_pedido_id: idBase(pedidoId) })
      ));
    },

    cancelarPedido: function (pedidoId, motivo) {
      return ponerPedido(aPedido(rpc('cancelar_pedido', {
        p_pedido_id: idBase(pedidoId),
        p_motivo: motivo && motivo.length >= 3 ? motivo : 'Cancelado desde el panel',
      })));
    },

    anularPedido: function (pedidoId, motivo, quien, itemsBaja) {
      const r = rpc('anular_pedido', {
        p_pedido_id: idBase(pedidoId),
        p_motivo: motivo,
        // Lo que NO vuelve al inventario; vacío = vuelve todo, como siempre
        p_items_baja: (itemsBaja || []).map(Number).filter(Boolean),
      });
      const p = ponerPedido(aPedido(r.pedido));
      despuesDeInventario(); // el retorno de mercancía es una entrada nueva
      return {
        pedido: p,
        retorno: {
          productos: r.retorno.productos || [],
          diferido: r.retorno.diferido,
          jornadaRetorno: r.retorno.jornada_retorno,
        },
      };
    },

    /* `metodo`: con qué pagó de verdad el cliente. Sólo se envía si cambia,
       así que confirmar sin cambiar el método funciona también con una base
       que aún no tiene instalado el 16_pagos_en_caja.sql. */
    confirmarPago: function (pedidoId, referencia, quien, metodo) {
      const actual = buscarEnMemoria(pedidoId);
      const args = { p_pedido_id: idBase(pedidoId), p_referencia: referencia || null };
      if (metodo && (!actual || actual.metodoPago !== metodo)) args.p_metodo = metodo;
      return ponerPedido(aPedido(rpc('confirmar_pago', args)));
    },

    /* Cobrar en partes (migración 56). `partes`: [{ metodo, base }]. El
       recargo de cada parte lo calcula la base. */
    confirmarPagoDividido: function (pedidoId, partes, referencia) {
      return ponerPedido(aPedido(rpc('confirmar_pago_dividido', {
        p_pedido_id: idBase(pedidoId),
        p_partes: (partes || []).map((x) => ({ metodo: x.metodo, base: Number(x.base) || 0 })),
        p_referencia: referencia || null,
      })));
    },

    /* Varios cobros en UN viaje. Lo caro no es el trabajo -la base
       tarda unos 16 ms- sino la ida y vuelta, que ronda el medio
       segundo. Veinte cobros de uno en uno eran ~9 s con la pantalla
       congelada; así es un solo viaje.

       La respuesta trae los pedidos YA actualizados, así que se meten en
       memoria aquí mismo y el panel no tiene que volver a preguntar. */
    /* ---- Comanda impresa (migración 52) ---- */
    configurarComanda: function (sucursalId, activa) {
      const r = rpc('configurar_comanda', { p_unidad_id: Number(sucursalId), p_activa: !!activa });
      S.cargarRemoto({
        sucursales: S.leerRemoto('sucursales', []).map((s) => (Number(s.id) === Number(sucursalId) ? aUnidad(r) : s)),
      });
      return aUnidad(r);
    },

    /* ---- Bodega por sede (migración 75) ---- */
    configurarBodega: function (sucursalId, activa) {
      const r = rpc('configurar_bodega', { p_unidad_id: Number(sucursalId), p_activa: !!activa });
      S.cargarRemoto({
        sucursales: S.leerRemoto('sucursales', []).map((s) => (Number(s.id) === Number(sucursalId) ? aUnidad(r) : s)),
      });
      return aUnidad(r);
    },

    configurarCajon: function (sucursalId, activo) {
      const r = rpc('configurar_cajon', { p_unidad_id: Number(sucursalId), p_activo: !!activo });
      S.cargarRemoto({
        sucursales: S.leerRemoto('sucursales', []).map((s) => (Number(s.id) === Number(sucursalId) ? aUnidad(r) : s)),
      });
      return aUnidad(r);
    },

    /* ---- Numeración de facturas por sede (migración 62) ---- */
    configurarPrefijoFactura: function (sucursalId, prefijo) {
      const r = rpc('configurar_prefijo_factura', { p_unidad_id: Number(sucursalId), p_prefijo: String(prefijo || '') });
      S.cargarRemoto({
        sucursales: S.leerRemoto('sucursales', []).map((s) => (Number(s.id) === Number(sucursalId) ? aUnidad(r) : s)),
      });
      return aUnidad(r);
    },

    /* ---- Domicilios por sede (migración 57) ---- */
    configurarDomicilio: function (sucursalId, activo) {
      const r = rpc('configurar_domicilio', { p_unidad_id: Number(sucursalId), p_activo: !!activo });
      S.cargarRemoto({
        sucursales: S.leerRemoto('sucursales', []).map((s) => (Number(s.id) === Number(sucursalId) ? aUnidad(r) : s)),
      });
      return aUnidad(r);
    },

    comandaLista: function (pedidoId) {
      return ponerPedido(aPedido(rpc('comanda_lista', { p_pedido_id: idBase(pedidoId) })));
    },

    comandaEntregada: function (pedidoId) {
      return ponerPedido(aPedido(rpc('comanda_entregada', { p_pedido_id: idBase(pedidoId) })));
    },

    reimprimirComanda: function (pedidoId) {
      return ponerPedido(aPedido(rpc('reimprimir_comanda', { p_pedido_id: idBase(pedidoId) })));
    },

    /* Asíncronas: las usa la estación en segundo plano */
    tomarComandas: function (sucursalId) {
      return rpcAsync('tomar_comandas', { p_unidad_id: Number(sucursalId) }).then(function (lista) {
        return (lista || []).map(function (x) {
          const p = aPedido(x.pedido);
          ponerPedido(p);
          return { pedido: p, cocina: (x.cocina || []).map(Number) };
        });
      });
    },

    estadoComandas: function (sucursalId) {
      return rpcAsync('estado_comandas', { p_unidad_id: Number(sucursalId) });
    },

    /* (70) La estación se entera AL INSTANTE de que hay algo que imprimir:
       la base avisa por Supabase Realtime en el canal de la sede. Protocolo
       Phoenix a mano (unirse, latido cada 25 s, reconectar si se cae), sin
       cargar la librería. El aviso no trae datos: sólo dice «pregunta ya».
       Devuelve { vivo, cerrar }; `vivo` es true mientras el canal esté unido. */
    escucharComandas: function (sucursalId, alAviso) {
      const url = String(CFG.url || '').replace(/^http/, 'ws').replace(/\/rest\/v1\/?$/, '/realtime/v1/websocket');
      if (url.indexOf('/realtime/') < 0 || typeof WebSocket === 'undefined' || !CFG.apikey) return null;
      const tema = 'realtime:taseca-comandas-' + Number(sucursalId);
      const estado = { vivo: false, cerrar: null };
      let ws = null;
      let latido = null;
      let ref = 0;
      let espera = 2000;
      let cerrado = false;

      function enviar(o) {
        try { ws.send(JSON.stringify(o)); } catch (e) { /* se reconecta solo */ }
      }
      function abrir() {
        if (cerrado) return;
        try {
          ws = new WebSocket(url + '?apikey=' + encodeURIComponent(CFG.apikey) + '&vsn=1.0.0');
        } catch (e) {
          return setTimeout(abrir, espera);
        }
        ws.onopen = function () {
          enviar({ topic: tema, event: 'phx_join', ref: String(++ref),
                   payload: { config: { broadcast: { self: false, ack: false }, presence: { key: '' }, private: false } } });
          clearInterval(latido);
          latido = setInterval(function () {
            enviar({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(++ref) });
          }, 25000);
        };
        ws.onmessage = function (m) {
          let d;
          try { d = JSON.parse(m.data); } catch (e) { return; }
          if (d.topic !== tema) return;
          if (d.event === 'phx_reply' && d.payload && d.payload.status === 'ok') {
            estado.vivo = true;
            espera = 2000;
          } else if (d.event === 'broadcast') {
            alAviso();
          } else if (d.event === 'phx_error' || d.event === 'phx_close') {
            estado.vivo = false;
          }
        };
        ws.onclose = function () {
          estado.vivo = false;
          clearInterval(latido);
          if (cerrado) return;
          setTimeout(abrir, espera);
          espera = Math.min(espera * 2, 60000);
        };
        ws.onerror = function () {
          try { ws.close(); } catch (e) { /* onclose reconecta */ }
        };
      }
      abrir();
      estado.cerrar = function () {
        cerrado = true;
        estado.vivo = false;
        clearInterval(latido);
        try { ws.close(); } catch (e) { /* ya estaba cerrado */ }
      };
      return estado;
    },

    /* (61/65) CUENTAS SEMANALES: Nequi, Daviplata… de UNA sede. La base
       hace todas las cuentas; aquí sólo se pide y se manda. */
    getCuentasSemana: function (semana, sucursalId) {
      return rpc('cuentas_semana', { p_semana: semana || null, p_unidad: Number(sucursalId) || null });
    },
    configurarSemanaCuentas: function (dia) {
      return rpc('configurar_semana_cuentas', { p_dia: Number(dia) });
    },
    registrarBaseCuenta: function (datos) {
      return rpc('registrar_base_cuenta', { p_base: datos });
    },
    registrarRetiroCuenta: function (datos) {
      return rpc('registrar_retiro_cuenta', { p_retiro: datos });
    },
    anularRetiroCuenta: function (id, motivo) {
      return rpc('anular_retiro_cuenta', { p_id: Number(id), p_motivo: motivo });
    },
    cerrarSemanaCuentas: function (datos) {
      return rpc('cerrar_semana_cuentas', { p_cierre: datos });
    },

    getDomiciliarios: function (sucursalId) {
      return domiciliarios
        .filter((d) => !sucursalId || !d.unidades.length || d.unidades.indexOf(Number(sucursalId)) >= 0)
        .map((d) => ({ id: d.id, nombre: d.nombre }));
    },

    asignarDomiciliario: function (pedidoId, usuarioId) {
      return ponerPedido(aPedido(rpc('asignar_domiciliario', {
        p_pedido_id: idBase(pedidoId),
        p_domiciliario_id: usuarioId ? Number(usuarioId) : null,
      })));
    },

    confirmarPagos: function (ids, referencia) {
      const r = rpc('confirmar_pagos', {
        p_pedidos: (ids || []).map(idBase),
        p_referencia: referencia || null,
      });
      (r && r.pedidos ? r.pedidos : []).forEach(function (x) {
        ponerPedido(aPedido(x));
      });
      return r;
    },

    rechazarPago: function (pedidoId, motivo) {
      return ponerPedido(aPedido(rpc('rechazar_pago', { p_pedido_id: idBase(pedidoId), p_motivo: motivo || null })));
    },

    // La semilla de ejemplo es del modo local: la base ya trae sus datos
    sembrar: function () {},

    /* Es una LECTURA que el panel hace al arrancar (Ajustes): nunca debe
       fallar, o se corta el arranque de Mesas, Cocina y Entregas. En la
       base las facturas de prueba se borran con api.sp_borrar_facturas_prueba. */
    contarFacturasPrueba: function () {
      return { pedidos: 0, entradas: 0 };
    },
  };

  /* =====================================================================
     CARTA Y MENÚ DEL DÍA (fase 2 · bloque 1)

     Las pantallas de edición no cambian: cada acción sigue pasando por la
     función del Store, con sus mismas validaciones, sobre los datos en
     memoria. Aquí se compara el catálogo antes y después, se manda a la
     base SÓLO lo que cambió (rest.sincronizar_catalogo, una transacción) y
     se vuelve a cargar el catálogo con los ids definitivos. Si la base
     rechaza el cambio, la memoria vuelve a como estaba y la pantalla
     muestra el motivo.
     ===================================================================== */
  const SINCRONIZADAS = [
    'guardarCategoria', 'borrarCategoria', 'guardarPlatoCarta', 'borrarPlatoCarta', 'ajustarPlatoCarta',
    'guardarPlatoDia', 'borrarPlatoDia', 'copiarPlatosDia', 'moverPlatoDia', 'copiarMenuDia',
    'setTipoMenuDia', 'setAcompanamientosMenu', 'guardarDatosArmado', 'guardarCategoriaArmado', 'borrarCategoriaArmado',
    'moverCategoriaArmado', 'guardarOpcionArmado', 'borrarOpcionArmado', 'moverOpcionArmado',
    'guardarTextoMenuDia',
  ];
  const CLAVES_CATALOGO = ['categorias', 'cartaV2', 'menusDia', 'dia'];

  function fotoCatalogo() {
    const f = {};
    CLAVES_CATALOGO.forEach((k) => (f[k] = S.leerRemoto(k, [])));
    return f;
  }

  /* Registros nuevos o modificados, e ids que desaparecieron. */
  function diferencia(antes, despues) {
    const previos = {};
    antes.forEach((x) => (previos[String(x.id)] = JSON.stringify(x)));
    const cambiados = [];
    const vistos = {};
    despues.forEach(function (x) {
      const id = String(x.id);
      vistos[id] = true;
      if (previos[id] !== JSON.stringify(x)) cambiados.push(x);
    });
    return { cambiados: cambiados, borrados: Object.keys(previos).filter((id) => !vistos[id]) };
  }

  /* Un menú que pasa a "armado" sin categorías (venía de la base como menú
     del chef) arranca con las de siempre, como en el modo local. */
  function conCategoriasPorDefecto(doc) {
    const a = doc.armado || {};
    if (doc.tipo !== 'armado' || (a.categorias && a.categorias.length)) return doc;
    return Object.assign({}, doc, {
      armado: Object.assign({}, a, {
        categorias: (NASCAR.CATEGORIAS_ARMADO || []).map((c, i) => ({
          id: 'nueva' + i,
          nombre: c.nombre,
          icono: c.icono || '',
          obligatoria: c.obligatoria !== false,
          maxSeleccion: c.maxSeleccion || 1,
          activa: true,
          opciones: [],
        })),
      }),
    });
  }

  function cambiosDelCatalogo(antes, despues) {
    const cat = diferencia(antes.categorias, despues.categorias);
    const car = diferencia(antes.cartaV2, despues.cartaV2);
    const men = diferencia(antes.menusDia, despues.menusDia);
    const dia = diferencia(antes.dia, despues.dia);
    const c = {};
    if (cat.cambiados.length) c.categorias = cat.cambiados;
    if (cat.borrados.length) c.categorias_borradas = cat.borrados;
    if (car.cambiados.length) c.productos = car.cambiados;
    if (car.borrados.length) c.productos_borrados = car.borrados;
    if (men.cambiados.length) c.menus = men.cambiados.map(conCategoriasPorDefecto);
    if (dia.borrados.length) c.platos_borrados = dia.borrados;
    if (dia.cambiados.length) c.platos = dia.cambiados;
    return Object.keys(c).length ? c : null;
  }

  /* =====================================================================
     STOCK, ENTRADAS Y CIERRES (fase 2 · bloque 3)

     Aquí no sirve comparar antes y después: en la base las entradas no se
     editan (se anulan y se registra la correcta), el stock es por unidad y
     el cruce se calcula con TODAS las ventas del tramo, no con los pedidos
     que este navegador tiene en memoria. Cada acción llama a su función
     de la base y después se recarga el inventario.

     COSTO DE RED: el inventario (~200 KB con 62 días de cierres) baja al
     entrar y después de guardar. El refresco de 5 minutos sólo pregunta
     por /inventario_marca (unos bytes) y recarga si algo cambió. El cruce
     se guarda 5 minutos, porque el panel se repinta cada 20 segundos.
     ===================================================================== */
  let marcaInventario = null;
  const cacheCruce = {}; // clave -> { ts, valor }
  const VIGENCIA_CRUCE_MS = 300000;

  function aStock(s) {
    const unidades = s.unidades || [];
    const u = unidades[0] || {};
    return {
      codigo: s.codigo,
      idBase: s.insumo_id,
      empresaId: empresa.codigo,
      nombre: s.nombre,
      categoria: s.categoria || 'General',
      area: s.area,
      unidad: s.unidad_medida || 'unidad',
      activo: s.activo,
      /* Qué platos gastan este insumo y cuánto gasta cada uno. La vista
         devuelve pares desde 28_recetas_cantidad.sql; antes devolvía
         sólo ids, y con esos la cantidad es 1. */
      ventaRefIds: (s.productos || []).map(function (x) {
        if (x && typeof x === 'object')
          return { refId: 'p' + x.producto_id, cantidad: Number(x.cantidad) || 1, cambiable: x.cambiable === true };
        return { refId: 'p' + x, cantidad: 1 };
      }),
      // (58) Insumos con el mismo grupo se cambian uno por otro al vender
      grupoCambio: s.grupo_cambio || '',
      /* El stock es de CADA unidad. `stockActual` y `stockMinimo` son los
         de la primera sólo como valor por defecto: quien mira una sede
         los toma de `porUnidad` (store.getStock con sucursalId). Antes se
         usaba siempre la primera, y la sede 2 veía y editaba el número
         de la sede principal. */
      stockActual: n(u.stock_actual),
      stockMinimo: n(u.stock_minimo),
      porUnidad: unidades.reduce(function (acc, x) {
        acc[x.unidad_id] = { stockActual: n(x.stock_actual), stockMinimo: n(x.stock_minimo) };
        return acc;
      }, {}),
      sucursales: unidades.map((x) => x.unidad_id),
    };
  }

  function aCierre(c) {
    if (!c) return null;
    const historial = [{ ts: c.creado_en, texto: 'Cierre registrado' }];
    if (c.actualizado_en && c.actualizado_en !== c.creado_en && !c.revisado_en)
      historial.push({ ts: c.actualizado_en, texto: 'Última corrección por ' + (c.registrado_por || '—') });
    if (c.aplicado_a_stock) historial.push({ ts: c.actualizado_en, texto: 'Saldos aplicados al stock actual' });
    if (c.revisado_en) historial.push({ ts: c.revisado_en, texto: 'Revisado por ' + (c.revisado_por || 'Administración') });
    return {
      id: 'ci' + c.cierre_id,
      idBase: c.cierre_id,
      empresaId: empresa.codigo,
      sucursalId: c.unidad_id,
      fechaCierre: c.fecha_operativa,
      fechaRegistro: c.creado_en,
      area: c.area,
      usuarioId: c.registrado_por_id || null,
      usuarioNombre: c.registrado_por || '—',
      estado: c.estado,
      productos: (c.productos || []).map((p) => ({ codigo: p.codigo, nombre: p.nombre, saldo: n(p.saldo) })),
      // Lo que se contó entero (pollos sin despresar), ya sumado en cada presa (migración 55)
      despieces: c.conteo_despieces || [],
      observaciones: c.observacion || '',
      aplicadoAStock: !!c.aplicado_a_stock,
      // (63) Lo vendido después de registrarlo va a la jornada siguiente (los de antes no cortan)
      cortaVentas: c.corta_ventas === true,
      actualizado: c.actualizado_en,
      historial: historial,
    };
  }

  function aEntrada(e) {
    return {
      id: 'en' + e.entrada_id,
      idBase: e.entrada_id,
      empresaId: empresa.codigo,
      fecha: e.fecha_operativa,
      sucursalId: e.unidad_id,
      codigo: e.codigo,
      nombre: e.nombre,
      area: e.area,
      cantidad: n(e.cantidad),
      tipoEntrada: e.tipo,
      observacion: e.observacion || '',
      registrado: e.creado_en,
      usuarioId: e.usuario_id || null,
      usuarioNombre: e.registrada_por || 'Sistema',
      factura: e.factura || null,
      // Si salió de un despiece (Pollo entero → presas), todo el lote va junto
      loteDespiece: e.lote_despiece ? 'lt' + e.lote_despiece : null,
      despiece: e.despiece || null,
      // (64) Traslado entre sedes: las dos mitades se eliminan juntas
      trasladoId: e.traslado_id ? 'tr' + e.traslado_id : null,
      trasladoOtraSede: e.traslado_otra_sede || null,
      // (75) Bodega: la fila es de la bodega; sacar/devolver/contar van enlazados
      enBodega: e.en_bodega === true,
      movimientoBodega: e.movimiento_bodega ? 'mb' + e.movimiento_bodega : null,
      historial: [],
    };
  }

  function aDespiece(d) {
    return {
      id: 'ds' + d.despiece_id,
      idBase: d.despiece_id,
      empresaId: empresa.codigo,
      nombre: d.nombre,
      activo: d.activo !== false,
      componentes: (d.componentes || []).map((c) => ({
        codigo: c.codigo, nombre: c.nombre, area: c.area, cantidad: n(c.cantidad),
      })),
    };
  }

  function cargarInventario() {
    if (!token()) {
      marcaInventario = null;
      S.cargarRemoto({ stock: [], cierres: [], entradas: [], despieces: [] });
      return;
    }
    // La marca primero: lo que cambie mientras se descarga se ve en el siguiente refresco
    const m = obtener('/inventario_marca');
    const stock = obtener('/stock?order=codigo');
    const cierres = obtener('/cierres?order=fecha_operativa.desc');
    const entradas = obtener('/entradas?order=fecha_operativa.desc,entrada_id.desc');
    const despieces = obtener('/despieces?order=nombre');
    marcaInventario = m.length ? m[0].marca : null;
    Object.keys(cacheCruce).forEach((k) => delete cacheCruce[k]);
    S.cargarRemoto({
      stock: stock.map(aStock), cierres: cierres.map(aCierre), entradas: entradas.map(aEntrada),
      despieces: despieces.map(aDespiece),
    });
  }

  /* ¿Cambió algo del inventario? Unos bytes; recarga sólo si sí. */
  function refrescarInventario(forzarCruce) {
    if (caido || !token() || sinOperacion()) return;
    if (forzarCruce) Object.keys(cacheCruce).forEach((k) => delete cacheCruce[k]);
    obtenerAsync('/inventario_marca')
      .then(function (m) {
        const nueva = m.length ? m[0].marca : null;
        if (nueva !== marcaInventario) cargarInventario();
      })
      .catch(() => {});
  }

  function despuesDeInventario() {
    try {
      cargarInventario();
    } catch (e) {
      /* ya quedó guardado; el siguiente refresco lo pone al día */
    }
  }

  function idDe(prefijo, id) {
    const m = new RegExp('^' + prefijo + '(\\d+)$').exec(String(id));
    if (!m) throw new Error('Ese registro es del modo local de este navegador y no existe en la base de datos.');
    return Number(m[1]);
  }

  /**
   * Qué gasta un insumo, para mandárselo a la base.
   *
   * Pares {producto_id, cantidad}, no una lista de ids: la cantidad es
   * cuánto gasta cada venta de ese plato —un pollo entero gasta 2 alas—
   * y es lo que core.producto_insumos.cantidad guarda.
   *
   * Acepta las dos formas, igual que el store: la lista de ids de
   * siempre (que vale 1) y la de pares.
   */
  function productosDeCarta(refs) {
    return (refs || [])
      .map(function (x) {
        const ref = x && typeof x === 'object' ? x.refId : x;
        if (!ref) return null;
        if (!/^p\d+$/.test(String(ref)))
          throw new Error('Ese producto de la carta es del modo local de este navegador. Elige uno de la lista.');
        const cant = x && typeof x === 'object' ? Number(x.cantidad) : NaN;
        const fila = { producto_id: Number(String(ref).slice(1)), cantidad: cant > 0 ? cant : 1 };
        // (58) Sólo si viene dicho: sin el dato, la base deja lo que había
        if (x && typeof x === 'object' && typeof x.cambiable === 'boolean') fila.cambiable = x.cambiable;
        return fila;
      })
      .filter(Boolean);
  }

  function cruceDesdeBase(r, sucursalId, fechaCierre, area) {
    const filas = (r.filas || []).map(function (f) {
      const IN = n(f.IN);
      const EN = n(f.EN);
      const Z = n(f.Z);
      const SLDC = IN + EN - Z;
      const registrado = !!f.registrado;
      const SD = registrado ? n(f.SD) : null;
      const DF = registrado ? SD - SLDC : null;
      return {
        codigo: f.codigo,
        nombre: f.nombre,
        categoria: f.categoria,
        unidad: f.unidad || '',
        IN: IN,
        origenIN: f.origenIN || 'sin-dato',
        fuenteIN: f.fuenteIN || null,
        EN: EN,
        Z: Z,
        SD: SD,
        SLDC: SLDC,
        DF: DF,
        registrado: registrado,
        estado: !registrado ? 'sin-registrar' : DF === 0 ? 'ok' : DF > 0 ? 'sobrante' : 'faltante',
      };
    });

    const conSD = filas.filter((f) => f.registrado);
    const resumen = {
      revisados: conSD.length,
      totalCatalogo: filas.length,
      sinRegistrar: filas.length - conSD.length,
      ok: conSD.filter((f) => f.DF === 0).length,
      sobrantes: conSD.filter((f) => f.DF > 0).length,
      faltantes: conSD.filter((f) => f.DF < 0).length,
      diferenciaTotal: conSD.reduce((s, f) => s + f.DF, 0),
      unidadesSobrantes: conSD.filter((f) => f.DF > 0).reduce((s, f) => s + f.DF, 0),
      unidadesFaltantes: conSD.filter((f) => f.DF < 0).reduce((s, f) => s + Math.abs(f.DF), 0),
      inDesdeCierre: filas.filter((f) => f.origenIN === 'cierre').length,
      inDesdeStock: filas.filter((f) => f.origenIN === 'stock').length,
      inSinDato: filas.filter((f) => f.origenIN === 'sin-dato').length,
    };
    resumen.sinDiferencias = resumen.revisados > 0 && resumen.sobrantes === 0 && resumen.faltantes === 0;

    const anterior = r.cierre_anterior
      ? S.getCierre('ci' + r.cierre_anterior.cierre_id) || { id: 'ci' + r.cierre_anterior.cierre_id, fechaCierre: r.cierre_anterior.fecha }
      : null;

    return {
      sucursalId: Number(sucursalId),
      fechaCierre: fechaCierre,
      area: area,
      cierre: aCierre(r.cierre),
      hayCierre: !!r.cierre,
      cierreAnterior: anterior,
      hayCierreAnterior: !!anterior,
      filas: filas,
      resumen: resumen,
    };
  }

  const inventario = {
    guardarProductoStock: function (datos, codigoOriginal) {
      const buscado = String(codigoOriginal || datos.codigo || '').trim().toUpperCase();
      const base = S.leerRemoto('stock', []).find((p) => p.codigo === buscado) || null;
      const cambios = Object.assign({}, datos);
      // La sede cuyo stock se está editando (la que se mira en el panel)
      const uStock = Number(cambios.unidadStock) || Number(S.unidadActivaId());
      delete cambios.unidadStock;
      if (Array.isArray(cambios.sucursales) && !cambios.sucursales.length) delete cambios.sucursales;
      const r = Object.assign({}, base || {}, cambios);
      const unidades = (r.sucursales && r.sucursales.length ? r.sucursales : [S.unidadActivaId()])
        .map(Number)
        .filter(Boolean);
      // Lo que esa sede tiene hoy, para mandar sólo lo que cambió
      const actual = (base && base.porUnidad && base.porUnidad[uStock]) || base;

      const insumo = {
        insumo_id: base ? base.idBase : null,
        codigo: r.codigo,
        nombre: r.nombre,
        categoria: r.categoria || 'General',
        area: r.area || 'comidas',
        unidad: r.unidad || 'unidad',
        activo: r.activo !== false,
        unidades: unidades,
      };
      // Sólo lo que cambió: el stock de los demás productos no se toca
      if (cambios.stockActual !== undefined && (!actual || Number(cambios.stockActual) !== Number(actual.stockActual)))
        insumo.stock_actual = Number(cambios.stockActual);
      if (cambios.stockMinimo !== undefined && (!actual || Number(cambios.stockMinimo) !== Number(actual.stockMinimo)))
        insumo.stock_minimo = Number(cambios.stockMinimo);

      /* La base escribe el stock en TODAS las unidades que se le pasen
         (sp_guardar_insumo), y las unidades sólo se agregan, nunca se
         quitan. Así que, para un producto que ya existe, si cambió el
         stock se le pasa sólo la sede que se está editando: las demás
         quedan como estaban. Antes se pasaban todas y el número de una
         sede se copiaba en las otras. */
      if (base && (insumo.stock_actual !== undefined || insumo.stock_minimo !== undefined)) {
        const destino = unidades.indexOf(uStock) >= 0 ? uStock : unidades.length === 1 ? unidades[0] : null;
        if (!destino)
          throw new Error('Este producto está en varias sedes: elige arriba la sede cuyo stock quieres cambiar.');
        insumo.unidades = [destino];
      }
      if (cambios.ventaRefIds !== undefined) insumo.productos = productosDeCarta(cambios.ventaRefIds);
      // (58) El grupo de cambio: vacío lo quita; sin el campo, no se toca
      if (cambios.grupoCambio !== undefined) insumo.grupo_cambio = String(cambios.grupoCambio || '').trim();

      rpc('guardar_insumo', { p_insumo: insumo });
      despuesDeInventario();
      return S.getStock({ todos: true });
    },

    /* (60) Un grupo de cambio de un golpe: nombre, nombre anterior (si se
       renombra) y sus integrantes. La base revisa que no haya otro igual. */
    guardarGrupoCambio: function (datos) {
      const stock = S.leerRemoto('stock', []);
      const ids = (datos.codigos || [])
        .map((c) => (stock.find((p) => p.codigo === String(c).trim().toUpperCase()) || {}).idBase)
        .filter(Boolean);
      rpc('guardar_grupo_cambio', {
        p_grupo: { nombre: datos.nombre, anterior: datos.anterior || null, insumos: ids },
      });
      despuesDeInventario();
      return S.gruposCambio();
    },

    activarProductoStock: function (codigo, activo) {
      return S.guardarProductoStock({ codigo: codigo, activo: !!activo }, codigo);
    },

    ajustarStockActual: function (codigo, cantidad, motivo) {
      const valor = Number(cantidad);
      if (!isFinite(valor) || valor < 0 || Math.floor(valor) !== valor)
        throw new Error('El stock debe ser un número entero mayor o igual a cero.');
      const p = S.leerRemoto('stock', []).find((x) => x.codigo === codigo);
      if (!p) throw new Error('Ese producto ya no existe. Recarga la página.');
      if ((p.sucursales || []).length !== 1)
        throw new Error('Este producto está en varias unidades: cambia su stock desde «Editar».');
      rpc('ajustar_stock', { p_unidad_id: p.sucursales[0], p_codigo: codigo, p_cantidad: valor });
      despuesDeInventario();
      return { codigo: codigo, stockActual: valor, motivo: motivo || '' };
    },

    aplicarCierreAStock: function (cierreId) {
      const aplicados = rpc('aplicar_cierre_a_stock', { p_cierre_id: idDe('ci', cierreId) });
      despuesDeInventario();
      return Number(aplicados) || 0;
    },

    guardarCierre: function (datos) {
      let r;
      try {
        r = rpc('registrar_cierre', {
          p_cierre: {
            unidad_id: Number(datos.sucursalId),
            area: datos.area,
            fecha: datos.fechaCierre,
            estado: datos.estado || 'completado',
            observacion: datos.observaciones || '',
            productos: (datos.productos || []).map((p) => ({ codigo: p.codigo, saldo: p.saldo })),
            despieces: datos.despieces || [],
            nuevo: true,
          },
        });
      } catch (e) {
        if (/YA_EXISTE/.test(e.message || '')) {
          despuesDeInventario();
          const err = new Error('YA_EXISTE');
          err.codigo = 'YA_EXISTE';
          const existente = S.buscarCierre(datos.sucursalId, datos.fechaCierre, datos.area);
          err.cierreId = existente ? existente.id : null;
          throw err;
        }
        throw e;
      }
      despuesDeInventario();
      return aCierre(r);
    },

    actualizarCierre: function (cierreId, cambios) {
      cambios = cambios || {};
      const c = S.getCierre(cierreId);
      if (!c) return null;
      if (cambios.estado === 'revisado') return S.cambiarEstadoCierre(cierreId, 'revisado');
      const r = rpc('registrar_cierre', {
        p_cierre: {
          unidad_id: c.sucursalId,
          area: c.area,
          fecha: c.fechaCierre,
          estado: cambios.estado || (c.estado === 'borrador' ? 'borrador' : 'completado'),
          observacion: cambios.observaciones !== undefined ? cambios.observaciones : c.observaciones,
          productos: (cambios.productos || c.productos).map((p) => ({ codigo: p.codigo, saldo: p.saldo })),
          despieces: cambios.despieces !== undefined ? cambios.despieces : (c.despieces || []),
          nuevo: false,
        },
      });
      despuesDeInventario();
      return aCierre(r);
    },

    cambiarEstadoCierre: function (cierreId, estado) {
      if (estado !== 'revisado') return S.actualizarCierre(cierreId, { estado: estado });
      const r = rpc('revisar_cierre', { p_cierre_id: idDe('ci', cierreId) });
      despuesDeInventario();
      return aCierre(r);
    },

    guardarEntrada: function (datos) {
      const r = rpc('registrar_entrada', {
        p_entrada: {
          unidad_id: Number(datos.sucursalId),
          codigo: datos.codigo,
          tipo: datos.tipoEntrada || 'compra',
          cantidad: datos.cantidad === '' || datos.cantidad == null ? null : Number(datos.cantidad),
          observacion: datos.observacion || '',
          fecha: datos.fecha,
        },
      });
      despuesDeInventario();
      return aEntrada(r);
    },

    actualizarEntrada: function (entradaId, datos) {
      datos = datos || {};
      const cambios = {};
      if (datos.fecha) cambios.fecha = datos.fecha;
      if (datos.codigo) cambios.codigo = datos.codigo;
      if (datos.sucursalId) cambios.unidad_id = Number(datos.sucursalId);
      if (datos.cantidad !== undefined) cambios.cantidad = datos.cantidad === '' ? null : Number(datos.cantidad);
      if (datos.tipoEntrada) cambios.tipo = datos.tipoEntrada;
      if (datos.observacion !== undefined) cambios.observacion = datos.observacion;
      if (cambios.cantidad === null) throw new Error('La cantidad debe ser un número entero mayor que cero.');
      const r = rpc('corregir_entrada', { p_entrada_id: idDe('en', entradaId), p_datos: cambios });
      despuesDeInventario();
      return aEntrada(r);
    },

    borrarEntrada: function (entradaId) {
      // Si es de un despiece, la base elimina el lote entero
      rpc('anular_entrada', { p_entrada_id: idDe('en', entradaId), p_motivo: 'Eliminada desde el panel' });
      despuesDeInventario();
      return true;
    },

    guardarDespiece: function (datos) {
      const r = rpc('guardar_despiece', {
        p_despiece: {
          despiece_id: datos.id ? idDe('ds', datos.id) : null,
          nombre: datos.nombre,
          activo: datos.activo !== false,
          componentes: (datos.componentes || []).map((c) => ({ codigo: c.codigo, cantidad: Number(c.cantidad) })),
        },
      });
      despuesDeInventario();
      return aDespiece(r);
    },

    borrarDespiece: function (despieceId) {
      const r = rpc('borrar_despiece', { p_despiece_id: idDe('ds', despieceId) });
      despuesDeInventario();
      return { desactivado: !!r.desactivado, borrado: !!r.borrado };
    },

    /* (64) Traslado entre sedes: la base pone la salida en el origen y la
       entrada aquí, enlazadas */
    registrarTraslado: function (datos) {
      const r = rpc('registrar_traslado', {
        p: {
          origen_id: Number(datos.origenId),
          destino_id: Number(datos.destinoId),
          fecha: datos.fecha,
          codigo: datos.codigo || null,
          despiece_id: datos.despieceId ? idDe('ds', datos.despieceId) : null,
          cantidad: datos.cantidad === '' || datos.cantidad == null ? null : Number(datos.cantidad),
          observacion: datos.observacion || '',
        },
      });
      despuesDeInventario();
      return { traslado: 'tr' + r.traslado_id, entradas: (r.entradas || []).map(aEntrada) };
    },

    /* (75) Sacar de bodega para vender, o devolver: −N/+N enlazados */
    moverBodega: function (datos) {
      const r = rpc('mover_bodega', {
        p: {
          unidad_id: Number(datos.sucursalId),
          fecha: datos.fecha,
          sentido: datos.sentido === 'devolver' ? 'devolver' : 'sacar',
          codigo: datos.codigo || null,
          despiece_id: datos.despieceId ? idDe('ds', datos.despieceId) : null,
          cantidad: datos.cantidad === '' || datos.cantidad == null ? null : Number(datos.cantidad),
          observacion: datos.observacion || '',
        },
      });
      despuesDeInventario();
      return { movimiento: 'mb' + r.movimiento_bodega, entradas: (r.entradas || []).map(aEntrada) };
    },

    contarBodega: function (datos) {
      const r = rpc('contar_bodega', {
        p: {
          unidad_id: Number(datos.sucursalId),
          fecha: datos.fecha,
          observacion: datos.observacion || '',
          conteos: (datos.conteos || []).filter((c) => c && c.cantidad !== '' && c.cantidad != null)
            .map((c) => ({ codigo: c.codigo, cantidad: Number(c.cantidad) })),
        },
      });
      despuesDeInventario();
      return { movimiento: 'mb' + r.movimiento_bodega, ajustados: n(r.ajustados) };
    },

    getBodega: function (sucursalId, desde, hasta) {
      const r = rpc('bodega_resumen', { p_unidad_id: Number(sucursalId), p_desde: desde, p_hasta: hasta });
      return (r.filas || []).map((f) => ({
        codigo: f.codigo, nombre: f.nombre, area: f.area,
        inicial: n(f.inicial), entradas: n(f.entradas), traslados: n(f.traslados),
        salidas: n(f.salidas), ajustes: n(f.ajustes), saldo: n(f.saldo),
      }));
    },

    guardarEntradaDespiece: function (datos) {
      const r = rpc('registrar_entrada_despiece', {
        p_entrada: {
          unidad_id: Number(datos.sucursalId),
          despiece_id: idDe('ds', datos.despieceId),
          tipo: datos.tipoEntrada || 'compra',
          cantidad: datos.cantidad === '' || datos.cantidad == null ? null : Number(datos.cantidad),
          observacion: datos.observacion || '',
          fecha: datos.fecha,
        },
      });
      despuesDeInventario();
      return { lote: 'lt' + r.lote_despiece, entradas: (r.entradas || []).map(aEntrada) };
    },

    calcularCruce: function (sucursalId, fechaCierre, area) {
      const clave = [sucursalId, fechaCierre, area, marcaInventario].join('|');
      const guardado = cacheCruce[clave];
      if (guardado && Date.now() - guardado.ts < VIGENCIA_CRUCE_MS) return guardado.valor;
      if (sinOperacion()) throw new Error('Elige primero la empresa que vas a administrar.');
      const r = rpc('cruce_inventario', { p_unidad_id: Number(sucursalId), p_fecha: fechaCierre, p_area: area });
      const valor = cruceDesdeBase(r, sucursalId, fechaCierre, area);
      cacheCruce[clave] = { ts: Date.now(), valor: valor };
      return valor;
    },
  };

  /* =====================================================================
     BASE DE CAJA, GASTOS Y CRUCE DE CAJA (fase 2 · bloque 4)

     Gastos y bases de los últimos 93 días viven en memoria (son pocos
     KB). Si alguien filtra desde antes, se baja ese tramo una vez.

     El cruce de caja de HOY y AYER se calcula aquí, con la misma función
     de siempre, porque los pedidos de esas jornadas ya están en memoria y
     se refrescan cada 8 segundos: sale gratis y al día. Para jornadas
     anteriores lo calcula la base (rest.informe_caja) y se guarda 5
     minutos, porque el panel se repinta cada 20 segundos.
     ===================================================================== */
  const DIAS_CAJA = 93;
  let marcaCaja = null;
  let desdeCaja = null; // primera jornada que ya está en memoria
  const cacheInforme = {};

  function restarDias(iso, dias) {
    const d = new Date(String(iso) + 'T12:00:00');
    d.setDate(d.getDate() - dias);
    return S.aISO(d);
  }

  function horaCorta(h) {
    return h ? String(h).slice(0, 5) : '';
  }

  function aGasto(g) {
    const suc = S.getSucursal(g.unidad_id);
    const historial = [{ ts: g.creado_en, texto: 'Gasto registrado por ' + (g.registrado_por || 'Sistema') }];
    if (g.confirmado_en) historial.push({ ts: g.confirmado_en, texto: 'Gasto confirmado por ' + (g.confirmado_por || '—') });
    if (g.anulado_en)
      historial.push({ ts: g.anulado_en, texto: 'Anulado por ' + (g.anulado_por || '—') + ': ' + (g.motivo_anulacion || '') });
    return {
      id: 'ga' + g.gasto_id,
      idBase: g.gasto_id,
      empresaId: empresa.codigo,
      consecutivo: g.consecutivo,
      fecha: g.fecha_operativa,
      hora: horaCorta(g.hora),
      sucursalId: g.unidad_id,
      sucursalNombre: suc ? suc.nombre : '',
      categoria: 'cg' + g.categoria_gasto_id,
      concepto: g.descripcion,
      tercero: g.tercero || '',
      valor: n(g.monto),
      metodoPago: g.metodo_pago,
      observaciones: g.observaciones || '',
      estado: g.estado,
      usuarioId: g.registrado_por_id || null,
      usuarioNombre: g.registrado_por || 'Sistema',
      rolUsuario: g.registrado_rol || null,
      creado: g.creado_en,
      confirmadoPor: g.confirmado_por || null,
      confirmado: g.confirmado_en || null,
      anuladoPor: g.anulado_por || null,
      anulado: g.anulado_en || null,
      motivoAnulacion: g.motivo_anulacion || '',
      historial: historial,
    };
  }

  function aBase(b) {
    if (!b) return null;
    return {
      id: 'ba' + b.base_id,
      idBase: b.base_id,
      empresaId: empresa.codigo,
      sucursalId: b.unidad_id,
      sucursalNombre: b.unidad || '',
      fecha: b.fecha_operativa,
      hora: horaCorta(b.hora),
      valor: n(b.monto),
      observaciones: b.observacion || '',
      usuarioId: b.usuario_id || null,
      usuarioNombre: b.registrada_por || 'Sistema',
      rol: b.rol || null,
      estado: b.vigente ? 'activa' : 'corregida',
      registrada: b.creado_en,
      corrigeA: b.reemplaza_a_id ? 'ba' + b.reemplaza_a_id : null,
      motivoCorreccion: b.motivo_correccion || '',
      efectivoContado: null,
      arqueadaPor: null,
      arqueada: null,
    };
  }

  function cargarCaja() {
    if (!token()) {
      marcaCaja = null;
      desdeCaja = null;
      S.cargarRemoto({ gastos: [], bases: [] });
      return;
    }
    const m = obtener('/caja_marca');
    const categorias = obtener('/categorias_gasto?order=categoria_gasto_id');
    // Las categorías de gasto son de la empresa: reemplazan a las de ejemplo
    NASCAR.CATEGORIAS_GASTO = categorias.map((c) => ({
      id: 'cg' + c.categoria_gasto_id,
      nombre: c.nombre,
      icono: c.icono || '📌',
      activa: c.activa,
    }));
    desdeCaja = restarDias(empresa.jornada_actual, DIAS_CAJA);
    const gastos = obtener('/gastos?fecha_operativa=gte.' + desdeCaja + '&order=fecha_operativa.desc,gasto_id.desc');
    const bases = obtener('/bases_caja?fecha_operativa=gte.' + desdeCaja + '&order=base_id.desc');
    marcaCaja = m.length ? m[0].marca : null;
    Object.keys(cacheInforme).forEach((k) => delete cacheInforme[k]);
    S.cargarRemoto({ gastos: gastos.map(aGasto), bases: bases.map(aBase) });
  }

  function refrescarCaja(forzar) {
    if (caido || !token() || sinOperacion()) return;
    if (forzar) Object.keys(cacheInforme).forEach((k) => delete cacheInforme[k]);
    obtenerAsync('/caja_marca')
      .then(function (m) {
        const nueva = m.length ? m[0].marca : null;
        if (nueva !== marcaCaja) cargarCaja();
      })
      .catch(() => {});
  }

  function despuesDeCaja() {
    try {
      cargarCaja();
    } catch (e) {
      /* ya quedó guardado; el siguiente refresco lo pone al día */
    }
  }

  /* Gastos y bases anteriores a lo que hay en memoria, una sola vez. */
  function asegurarCajaDesde(desde) {
    if (!desde || !desdeCaja || desde >= desdeCaja || !token()) return;
    const hasta = desdeCaja;
    const gastos = obtener('/gastos?fecha_operativa=gte.' + desde + '&fecha_operativa=lt.' + hasta);
    const bases = obtener('/bases_caja?fecha_operativa=gte.' + desde + '&fecha_operativa=lt.' + hasta);
    desdeCaja = desde;
    S.cargarRemoto({
      gastos: S.leerRemoto('gastos', []).concat(gastos.map(aGasto)),
      bases: S.leerRemoto('bases', []).concat(bases.map(aBase)),
    });
  }

  function bolsa() {
    return { efectivo: 0, transferencia: 0, otros: 0, total: 0 };
  }

  function sumar(b, grupo, valor) {
    const g = b[grupo] !== undefined ? grupo : 'otros';
    b[g] += valor;
    b.total += valor;
  }

  /* El informe de una jornada antigua, desde la base, con la forma de
     store.informeCaja(). */
  function informeDesdeBase(r, jornada, sucursalId) {
    const vendido = bolsa();
    const cobrado = bolsa();
    const porCobrar = bolsa();
    const anuladas = bolsa();
    const gastado = bolsa();
    const porMetodo = {};
    const porMetodoGasto = {};
    let nPedidos = 0, nPorCobrar = 0, nAnuladas = 0, rechazado = 0;
    let nGastos = 0, gastosPendientes = 0, montoPendienteGastos = 0;

    Object.keys(r.ventas || {}).forEach(function (m) {
      const v = r.ventas[m];
      nPedidos += n(v.n);
      nPorCobrar += n(v.nPendiente);
      rechazado += n(v.rechazado);
      porMetodo[m] = { n: n(v.n), vendido: n(v.vendido), cobrado: n(v.cobrado), pendiente: n(v.pendiente) };
      sumar(vendido, v.grupo, n(v.vendido));
      sumar(cobrado, v.grupo, n(v.cobrado));
      sumar(porCobrar, v.grupo, n(v.pendiente));
    });
    Object.keys(r.anuladas || {}).forEach(function (m) {
      const a = r.anuladas[m];
      nAnuladas += n(a.n);
      sumar(anuladas, a.grupo, n(a.total));
    });
    Object.keys(r.gastos || {}).forEach(function (m) {
      const g = r.gastos[m];
      nGastos += n(g.n);
      gastosPendientes += n(g.pendientes);
      montoPendienteGastos += n(g.montoPendiente);
      porMetodoGasto[m] = { n: n(g.n), total: n(g.total) };
      sumar(gastado, g.grupo, n(g.total));
    });

    const valorBase = n(r.base && r.base.valor);
    const efectivoEsperado = valorBase + cobrado.efectivo - gastado.efectivo;
    const e = S.getEmpresaActual();
    const suc = sucursalId ? S.getSucursal(sucursalId) : null;

    return {
      jornada: jornada,
      empresaId: empresa.codigo,
      empresaNombre: e ? e.nombre : empresa.nombre_comercial || '',
      sucursalId: sucursalId ? Number(sucursalId) : null,
      sucursalNombre: suc ? suc.nombre : 'Todas las sucursales',
      base: { registro: aBase(r.base && r.base.registro), valor: valorBase, unica: !!sucursalId },
      ventas: {
        n: nPedidos, vendido: vendido, cobrado: cobrado, porCobrar: porCobrar, nPorCobrar: nPorCobrar,
        rechazado: rechazado, porMetodo: porMetodo, anuladas: anuladas, nAnuladas: nAnuladas,
      },
      gastos: {
        n: nGastos, bolsa: gastado, porMetodo: porMetodoGasto, pendientes: gastosPendientes,
        montoPendiente: montoPendienteGastos,
      },
      efectivoEsperado: efectivoEsperado,
      rc: efectivoEsperado,
      transferenciasNetas: cobrado.transferencia - gastado.transferencia,
      otrosNetos: cobrado.otros - gastado.otros,
      arqueo: { hay: false, contado: null, diferencia: null },
      cierres: S.getCierres(sucursalId ? { sucursalId: sucursalId } : {}).filter((c) => c.fechaCierre === jornada),
    };
  }

  function idCategoriaGasto(cat) {
    if (!cat) return null;
    return idDe('cg', cat);
  }

  function crearCaja(originales) {
    return {
      getGastos: function (filtro) {
        if (filtro && filtro.desde) asegurarCajaDesde(filtro.desde);
        return originales.getGastos(filtro);
      },

      resumenGastos: function (desde, hasta, sucursalId) {
        asegurarCajaDesde(desde);
        return originales.resumenGastos(desde, hasta, sucursalId);
      },

      crearGasto: function (datos) {
        const r = rpc('guardar_gasto', {
          p_gasto: {
            unidad_id: Number(datos.sucursalId),
            fecha: datos.fecha,
            hora: datos.hora || null,
            categoria_gasto_id: idCategoriaGasto(datos.categoria),
            metodo_pago: datos.metodoPago || null,
            descripcion: datos.concepto || '',
            tercero: datos.tercero || '',
            observaciones: datos.observaciones || '',
            monto: datos.valor === '' || datos.valor == null ? null : Number(datos.valor),
          },
        });
        despuesDeCaja();
        return aGasto(r);
      },

      actualizarGasto: function (gastoId, datos) {
        const g = S.getGasto(gastoId);
        if (!g) throw new Error('No se encontró el gasto.');
        const x = Object.assign({}, g, datos || {});
        const r = rpc('guardar_gasto', {
          p_gasto: {
            gasto_id: idDe('ga', gastoId),
            fecha: x.fecha,
            hora: x.hora || null,
            categoria_gasto_id: idCategoriaGasto(x.categoria),
            metodo_pago: x.metodoPago || null,
            descripcion: x.concepto || '',
            tercero: x.tercero || '',
            observaciones: x.observaciones || '',
            monto: x.valor === '' || x.valor == null ? null : Number(x.valor),
          },
        });
        despuesDeCaja();
        return aGasto(r);
      },

      confirmarGasto: function (gastoId) {
        const r = rpc('confirmar_gasto', { p_gasto_id: idDe('ga', gastoId) });
        despuesDeCaja();
        return aGasto(r);
      },

      anularGasto: function (gastoId, motivo) {
        const r = rpc('anular_gasto', { p_gasto_id: idDe('ga', gastoId), p_motivo: motivo || '' });
        despuesDeCaja();
        return aGasto(r);
      },

      registrarBase: function (datos, opciones) {
        opciones = opciones || {};
        const r = rpc('registrar_base', {
          p_base: {
            unidad_id: Number(datos.sucursalId),
            fecha: datos.fecha,
            monto: datos.valor === '' || datos.valor == null ? null : Number(datos.valor),
            hora: datos.hora || null,
            observaciones: datos.observaciones || '',
            corregir: !!opciones.corregir,
            motivo: opciones.motivo || '',
          },
        });
        despuesDeCaja();
        return aBase(r);
      },

      informeCaja: function (fecha, sucursalId) {
        const jornada = fecha || S.hoyOperativo();
        // Hoy y ayer: con los datos en memoria, que se refrescan solos
        if (jornada >= ayer()) return originales.informeCaja(jornada, sucursalId);

        asegurarCajaDesde(jornada);
        const clave = [jornada, sucursalId || '', marcaCaja].join('|');
        const guardado = cacheInforme[clave];
        if (guardado && Date.now() - guardado.ts < VIGENCIA_CRUCE_MS) return guardado.valor;
        const r = rpc('informe_caja', { p_fecha: jornada, p_unidad_id: sucursalId ? Number(sucursalId) : null });
        const valor = informeDesdeBase(r, jornada, sucursalId);
        cacheInforme[clave] = { ts: Date.now(), valor: valor };
        return valor;
      },
    };
  }

  /* =====================================================================
     USUARIOS Y UNIDADES (fase 2 · bloque 2)
     Mismo mecanismo que la carta: la función del Store valida y cambia la
     memoria; aquí se manda a la base cada registro que cambió.
     ===================================================================== */
  const SINCRONIZADAS_UNIDADES = ['guardarSucursal', 'activarSucursal', 'guardarUnidad', 'activarUnidad'];
  const SINCRONIZADAS_USUARIOS = ['guardarUsuario', 'activarUsuario'];

  function aUnidadBase(u, previa) {
    const datos = {
      unidad_id: previa ? u.id : null, // un id que no existía lo inventó el navegador
      nombre: u.nombre,
      corto: u.corto || '',
      tipoNegocio: u.tipoNegocio,
      activa: u.activa !== false,
      direccion: u.direccion || '',
      ciudad: u.ciudad || '',
      telefono: u.telefono || '',
      whatsapp: u.whatsapp || '',
      horario: u.horario || '',
      mapa: u.mapa || '',
      mesas: Number(u.mesas) || 0,
      color: u.color || 'azul',
      colorMarca: (u.branding && u.branding.color) || '',
      zonas: (u.zonas || []).map((z) => ({ nombre: z.nombre, costo: Number(z.costo) || 0, min: Number(z.min) || 0 })),
    };
    if (u.pedidoMinimo !== undefined) datos.pedidoMinimo = Math.max(0, Number(u.pedidoMinimo) || 0); // (71)
    // (65) Sólo si la pantalla lo trae: lo que no viene vuelve a ser lo de la empresa
    if (Array.isArray(u.metodosPago))
      datos.metodos_pago = u.metodosPago
        .filter((x) => x.activo === false || String(x.cuenta || '').trim() || String(x.titular || '').trim())
        .map((x) => ({ metodo: x.id, activo: x.activo !== false, cuenta: x.cuenta || '', titular: x.titular || '' }));
    // El logo sólo viaja si cambió (pesa)
    const logo = (u.branding && u.branding.logo) || '';
    const logoPrevio = (previa && previa.branding && previa.branding.logo) || '';
    if (logo !== logoPrevio) datos.logo = logo;
    return datos;
  }

  function aUsuarioBase(u, previo) {
    const datos = {
      usuario_id: previo ? u.id : null,
      nombre: u.nombre,
      usuario: u.usuario,
      rol: u.rol,
      activo: u.activo !== false,
      /* Las unidades en las que trabaja: una, varias, o ninguna marcada
         —que es «todas» y viaja como []—. Antes se mandaba null para «no
         cambiar», porque la pantalla no sabía decir «varias» y había que
         conservar lo que hubiera en la base; ahora sí lo dice, así que se
         manda siempre lo que se eligió. */
      unidades: Array.isArray(u.unidades)
        ? u.unidades.map(Number).filter(Boolean)
        : u.sucursalId
        ? [Number(u.sucursalId)]
        : [],
    };
    if (u.pin && String(u.pin).trim()) datos.pin = String(u.pin).trim();
    return datos;
  }

  const TIPOS_SINCRONIZACION = {
    catalogo: {
      foto: fotoCatalogo,
      enviar: function (antes, despues) {
        const cambios = cambiosDelCatalogo(antes, despues);
        return cambios ? rpc('sincronizar_catalogo', { p_cambios: cambios }) : undefined;
      },
      recargar: cargarCatalogo,
    },
    unidades: {
      foto: () => ({ sucursales: S.leerRemoto('sucursales', []) }),
      enviar: function (antes, despues) {
        const previas = {};
        antes.sucursales.forEach((u) => (previas[String(u.id)] = u));
        const cambiadas = diferencia(antes.sucursales, despues.sucursales).cambiados;
        if (!cambiadas.length) return undefined;
        return cambiadas.map((u) => rpc('guardar_unidad', { p_unidad: aUnidadBase(u, previas[String(u.id)]) }));
      },
      recargar: cargarCatalogo,
    },
    usuarios: {
      foto: () => ({ usuarios: S.leerRemoto('usuarios', []) }),
      enviar: function (antes, despues) {
        const previos = {};
        antes.usuarios.forEach((u) => (previos[String(u.id)] = u));
        const cambiados = diferencia(antes.usuarios, despues.usuarios).cambiados;
        if (!cambiados.length) return undefined;
        return cambiados.map((u) => rpc('guardar_usuario', { p_usuario: aUsuarioBase(u, previos[String(u.id)]) }));
      },
      recargar: cargarUsuarios, // además borra de la memoria el PIN que se escribió
    },
  };

  function sincronizada(nombre, original, tipo) {
    const t = TIPOS_SINCRONIZACION[tipo || 'catalogo'];
    return function () {
      if (caido) throw new Error('No hay conexión con la base de datos. Recarga la página.');
      if (!token()) throw new Error('Tu sesión venció. Vuelve a entrar.');

      const antes = t.foto();
      let resultado;
      let respuesta;
      try {
        resultado = original.apply(null, arguments);
        respuesta = t.enviar(antes, t.foto());
        if (respuesta === undefined) return resultado;
      } catch (e) {
        S.cargarRemoto(antes); // nada a medias en pantalla
        throw e;
      }

      try {
        t.recargar(); // ids definitivos de lo que se acaba de crear
      } catch (e) {
        /* ya quedó guardado; el siguiente refresco lo pone al día */
      }

      // Si la base ocultó un producto en vez de borrarlo, la pantalla lo dice
      if (nombre === 'borrarPlatoCarta' && respuesta && (respuesta.desactivados || []).length) {
        return { eliminado: false, desactivado: true };
      }
      return resultado;
    };
  }

  /* Lo que todavía no escribe en la base: en vez de guardarse en memoria y
     perderse al recargar, avisa. */
  const SOLO_LECTURA = [
    'resetCarta', 'resetStock', 'borrarCierre', 'borrarComprobante', 'importar', 'borrarTodo', 'restablecerConfig',
  ];

  function soloLectura(nombre) {
    return function () {
      if (nombre === 'resetCarta') {
        throw new Error(
          'Con la base de datos la carta no vuelve a la de fábrica: edita, oculta o elimina los productos uno por uno.'
        );
      }
      if (nombre === 'resetStock') {
        throw new Error(
          'Con la base de datos el stock no vuelve al de fábrica: edita o desactiva los productos uno por uno.'
        );
      }
      if (nombre === 'borrarCierre') {
        throw new Error('Con la base de datos los cierres no se borran: se corrigen mientras no estén revisados.');
      }
      throw new Error(
        'En modo base de datos esta acción todavía no está disponible (fase 2). ' +
          'Hazla desde DBeaver o abre la aplicación con ?backend=local.'
      );
    };
  }

  /* =====================================================================
     AVISO DE CONEXIÓN
     ===================================================================== */
  function avisar(texto) {
    function pintar() {
      if (document.getElementById('avisoRemoto')) return;
      const d = document.createElement('div');
      d.id = 'avisoRemoto';
      d.setAttribute('role', 'alert');
      d.style.cssText =
        'position:fixed;left:0;right:0;bottom:0;z-index:9000;padding:12px 16px;background:#a30020;color:#fff;' +
        'font:14px/1.4 system-ui,sans-serif;text-align:center;box-shadow:0 -6px 20px rgba(0,0,0,.4)';
      d.innerHTML = texto;
      document.body.appendChild(d);
    }
    if (document.body) pintar();
    else document.addEventListener('DOMContentLoaded', pintar);
  }

  /* =====================================================================
     CONFIGURACIÓN, AJUSTES Y PANEL DE TASECA (fase 2 · bloque 5)
     ===================================================================== */

  /* Lo que se descarga según quién está conectado. */
  function cargarDatosDeSesion() {
    const s = S.getSesion();
    if (s && s.scope === 'platform' && (!s.empresaContext || PAGINA_PLATAFORMA)) {
      // SuperAdmin sin empresa elegida: no hay operación de ningún negocio
      S.cargarRemoto({ pedidos: [], usuarios: [], stock: [], cierres: [], entradas: [], gastos: [], bases: [] });
      cargarPlataforma();
      return;
    }
    cargarPedidos();
    cargarUsuarios();
    cargarDomiciliarios();
    cargarInventario();
    cargarCaja();
    arranque = null; // de aquí en adelante, cada cosa se pide cuando toca
  }

  function colorLargo(c) {
    const v = String(c || '').trim();
    return /^#[0-9a-f]{3}$/i.test(v) ? '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3] : v;
  }

  function temaParaBase(t, anterior) {
    const x = {
      primary: colorLargo(t.primary),
      secondary: colorLargo(t.secondary),
      accent: colorLargo(t.accent),
      background: colorLargo(t.background),
      fontFamily: t.fontFamily || '',
      patron: t.patron || '',
      modo: t.modo === 'claro' ? 'claro' : 'oscuro',
      logoTexto: t.logoTexto || '',
      logoAcento: t.logoAcento || '',
      iniciales: t.iniciales || '',
      lema: t.lema || '',
    };
    // Las imágenes sólo viajan si cambiaron
    const logo = typeof t.logo === 'string' ? t.logo : '';
    const favicon = typeof t.favicon === 'string' ? t.favicon : '';
    if (!anterior || logo !== (anterior.logo || '')) x.logo = logo;
    if (!anterior || favicon !== (anterior.favicon || '')) x.favicon = favicon;
    return x;
  }

  function fichaParaBase(e) {
    return {
      nombre_comercial: e.nombre,
      razon_social: e.razonSocial || '',
      nit: e.nit || '',
      telefono: e.telefono || '',
      whatsapp: e.whatsapp || '',
      email: e.email || '',
      activa: e.activa !== false,
    };
  }

  function exigirPlataforma() {
    if (!esPlataformaConectada()) throw new Error('Sólo la plataforma Taseca puede hacer esto.');
  }

  let cacheFacturas = null;

  const configuracion = {
    /* Datos del negocio y métodos de pago (⚙️ Configuración). */
    guardarConfig: function (cambios) {
      cambios = cambios || {};
      const soloMetodos = Object.keys(cambios).length === 1 && cambios.metodosPago;

      if (!soloMetodos) {
        const c = S.getConfig();
        const val = (k) => (cambios[k] !== undefined ? cambios[k] : c[k]);
        const contacto = Object.assign({}, c.contacto, cambios.contacto || {});
        const pago = Object.assign({}, c.pago, cambios.pago || {});
        const tiempos = Object.assign({}, c.tiempos, cambios.tiempos || {});
        const redes = Object.assign({}, c.redes, cambios.redes || {});
        const cuentas = [['Nequi', pago.nequi], ['Daviplata', pago.daviplata],
                         ['Bre-B', pago.breb], ['Bancolombia', pago.bancolombia]]
          .filter((x) => x[1] && String(x[1]).trim())
          .map((x) => ({ entidad: x[0], numero: String(x[1]).trim(), titular: pago.titular || '' }));
        rpc('guardar_configuracion', {
          p_datos: {
            nombre_comercial: val('marca'),
            eslogan: val('eslogan'),
            descripcion: val('descripcion'),
            nit: pago.nit,
            telefono: contacto.telefono,
            whatsapp: contacto.whatsapp,
            email: contacto.email,
            direccion: contacto.direccion,
            horario_general: contacto.horarioGeneral,
            tiempo_mesa: tiempos.mesa,
            tiempo_domicilio: tiempos.domicilio,
            instagram_url: redes.instagram,
            facebook_url: redes.facebook,
            hora_corte_operativa: val('horaCorteOperativa'),
          },
          p_cuentas: cuentas,
        });
      }
      if (cambios.metodosPago) {
        rpc('guardar_metodos_pago', {
          p_metodos: cambios.metodosPago.map((m) => ({
            codigo: m.id, activo: !!m.activo, descripcion: m.descripcion || null,
            recargo: Number(m.recargo) || 0,
            recargo_tipo: m.recargoTipo === 'porcentaje' ? 'porcentaje' : 'fijo',
          })),
        });
      }
      cargarCatalogo();
      return S.getConfig();
    },

    // (71) Máximo por producto: se prende por empresa
    configurarMaximos: function (activo) {
      rpc('configurar_maximos', { p_activo: !!activo });
      cargarCatalogo();
      return !!activo;
    },

    // (73) Lo cobrado que quedó abierto de ayer pasa solo a entregado
    configurarEntregaAutomatica: function (activo) {
      rpc('configurar_entrega_automatica', { p_activo: !!activo });
      cargarCatalogo();
      return !!activo;
    },

    /* 🧹 Ajustes → facturas de prueba. En la base todas tienen el código
       corto: "las del formato anterior" son siempre cero. */
    contarFacturasPrueba: function (alcance) {
      const cero = { pedidos: 0, entradas: 0 };
      if (alcance !== 'todas' || !token() || caido) return cero;
      if (NASCAR.Auth && !NASCAR.Auth.puede('pedidos_anular')) return cero;
      // El panel lo repinta con cada cambio: se pregunta como mucho una vez por minuto
      if (cacheFacturas && Date.now() - cacheFacturas.ts < 60000) return cacheFacturas.valor;
      try {
        const v = rpc('facturas_prueba');
        cacheFacturas = { ts: Date.now(), valor: { pedidos: n(v.pedidos), entradas: n(v.entradas) } };
        return cacheFacturas.valor;
      } catch (e) {
        return cero;
      }
    },

    borrarFacturasPrueba: function (alcance, confirmacion) {
      if (alcance !== 'todas') return { pedidos: 0, entradas: 0 };
      const r = rpc('borrar_facturas_prueba', { p_confirmacion: confirmacion || '' });
      cacheFacturas = null;
      cargarPedidos();
      despuesDeInventario();
      return { pedidos: n(r.pedidos), entradas: n(r.entradas) };
    },

    /* 🛠️ Panel de Taseca. */
    setEmpresaContexto: function (codigo) {
      const ses = S.getSesion();
      if (!ses || ses.scope !== 'platform') throw new Error('Sólo la plataforma administra empresas.');
      const r = rpc('entrar_empresa', { p_empresa: codigo || null });
      S.establecerSesion(Object.assign({}, ses, { empresaContext: codigo || null, token: r.token, expira: r.expira }));
      return codigo || null;
    },

    salirDeEmpresa: function () {
      return S.setEmpresaContexto(null);
    },

    guardarEmpresa: function (datos, opciones) {
      if (!opciones || !opciones.superadmin)
        throw new Error('Los datos de la empresa se cambian desde ⚙️ Configuración.');
      exigirPlataforma();
      const actual = S.getEmpresa(datos.id);
      if (!actual) throw new Error('Esa empresa no existe.');
      rpc('guardar_empresa', { p_empresa: datos.id, p_datos: fichaParaBase(Object.assign({}, actual, datos)) });
      cargarPlataforma();
      return S.getEmpresas({ todas: true });
    },

    activarEmpresa: function (codigo, activa, opciones) {
      return S.guardarEmpresa({ id: codigo, activa: !!activa }, opciones);
    },

    setModulos: function (codigo, modulos, opciones) {
      if (!opciones || opciones.superadmin !== true)
        throw new Error('Sólo el SuperAdmin puede cambiar los módulos de una empresa.');
      exigirPlataforma();
      Object.keys(modulos || {}).forEach(function (m) {
        rpc('modulo_empresa', { p_empresa: codigo, p_modulo: m, p_activo: !!modulos[m] });
      });
      cargarPlataforma();
      return S.getModulos(codigo);
    },

    setTheme: function (codigo, theme, opciones) {
      if (!opciones || opciones.superadmin !== true)
        throw new Error('Sólo el SuperAdmin puede cambiar el tema de una empresa.');
      exigirPlataforma();
      const actual = S.getEmpresa(codigo);
      rpc('guardar_tema_empresa', { p_empresa: codigo, p_tema: temaParaBase(theme || {}, actual && actual.theme) });
      cargarPlataforma();
      return S.getTheme(codigo);
    },

    altaEmpresa: function (d, opciones) {
      if (!opciones || opciones.superadmin !== true)
        throw new Error('Sólo el SuperAdmin puede dar de alta una empresa.');
      exigirPlataforma();
      d = d || {};
      const tipos = (NASCAR.TIPOS_NEGOCIO || []).map((t) => t.id);
      const tipo = tipos.indexOf(d.tipoNegocio) >= 0 ? d.tipoNegocio
        : tipos.indexOf(d.plantilla) >= 0 ? d.plantilla
        : d.plantilla === 'comercio' ? 'otro' : 'restaurante';
      const admin = d.admin && d.admin.usuario ? d.admin : null;

      const r = rpc('alta_empresa', {
        p_datos: Object.assign(fichaParaBase({
          nombre: d.nombre, razonSocial: d.razonSocial, nit: d.nit, telefono: d.telefono,
          whatsapp: d.whatsapp, email: d.email, activa: d.activa,
        }), {
          direccion: d.direccion || '',
          ciudad: d.ciudad || '',
          plantilla: d.plantilla || '',
          tipo_negocio: tipo,
          modulos: d.modulos || {},
          tema: temaParaBase(d.theme || {}, null),
          admin: admin ? { nombre: admin.nombre, usuario: admin.usuario, pin: admin.pin } : null,
        }),
      });
      cargarPlataforma();
      return {
        empresa: S.getEmpresa(r.codigo),
        sucursal: null,
        usuario: admin ? { usuario: String(admin.usuario).trim().toLowerCase(), nombre: admin.nombre } : null,
      };
    },
  };

  /* =====================================================================
     ARRANQUE
     ===================================================================== */
  function iniciar() {
    S.usarClavesRemotas(CLAVES);
    Object.keys(operaciones).forEach((k) => (S[k] = operaciones[k]));
    SINCRONIZADAS.forEach((k) => (S[k] = sincronizada(k, S[k], 'catalogo')));
    SINCRONIZADAS_UNIDADES.forEach((k) => (S[k] = sincronizada(k, S[k], 'unidades')));
    SINCRONIZADAS_USUARIOS.forEach((k) => (S[k] = sincronizada(k, S[k], 'usuarios')));
    Object.keys(inventario).forEach((k) => (S[k] = inventario[k]));
    const caja = crearCaja({ getGastos: S.getGastos, resumenGastos: S.resumenGastos, informeCaja: S.informeCaja });
    Object.keys(caja).forEach((k) => (S[k] = caja[k]));
    SOLO_LECTURA.forEach((k) => (S[k] = soloLectura(k)));

    Object.keys(configuracion).forEach((k) => (S[k] = configuracion[k]));

    // En la base cada entrada sube el stock sola (core.tg_entradas_stock)
    if (S.fijarEntradasSubenStock) S.fijarEntradasSubenStock(true);

    try {
      /* El panel de Taseca no es de ninguna empresa: entra sin catálogo y
         carga la lista de empresas cuando el SuperAdmin inicia sesión. */
      if (codigoEmpresa()) cargarCatalogo();
      try {
        cargarDatosDeSesion();
      } catch (e) {
        // Token vencido o inválido: se entra de nuevo
        S.establecerSesion(null);
        S.cargarRemoto({ pedidos: [], usuarios: [], stock: [], cierres: [], entradas: [], gastos: [], bases: [] });
      }
    } catch (e) {
      caido = true;
      console.error('[Remoto]', e);
      S.cargarRemoto({
        sucursales: [], categorias: [], cartaV2: [], menusDia: [], dia: [], pedidos: [], usuarios: [],
        stock: [], cierres: [], entradas: [], gastos: [], bases: [],
      });
      const detalle = /No hay conexión/.test(e.message || '') ? '' : ' ' + e.message;
      avisar(
        '<b>No hay conexión con la base de datos.</b>' + detalle +
          ' Inicia <code>iniciar-postgrest.bat</code> y recarga, o ' +
          '<a href="?backend=local" style="color:#fff;text-decoration:underline">trabaja en modo local</a>.'
      );
      return;
    }

    setInterval(refrescarPedidos, CFG.refrescoPedidosMs);
    setInterval(refrescarCatalogo, CFG.refrescoCatalogoMs);
    // Al volver a la pestaña se ponen al día de inmediato
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refrescarPedidos();
    });
  }

  if (activo) iniciar();

  return {
    activo: activo,
    get caido() {
      return caido;
    },
    get empresa() {
      return empresa;
    },
    /* auth.js pregunta antes de conceder un permiso. */
    permisoDisponible: function (permiso) {
      return !activo || PERMISOS_FASE_2.indexOf(permiso) < 0;
    },
    asegurarHistorial: asegurarHistorial,
    /* Al entrar a Stock, Cierres o Entradas: se pone al día si algo cambió. */
    refrescarInventario: function () {
      if (activo) refrescarInventario(true);
    },
    /* Al entrar a Gastos o al Cruce de caja. */
    refrescarCaja: function () {
      if (activo) refrescarCaja(true);
    },
    refrescar: function () {
      refrescarCatalogo();
      refrescarPedidos();
    },
  };
})();
