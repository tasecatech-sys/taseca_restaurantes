/* ==========================================================================
   NASCAR · app.js
   Lógica de la landing pública: menú del día, carta, carrito, checkout
   de domicilio y seguimiento de pedidos.
   ========================================================================== */

(function () {
  'use strict';

  const S = NASCAR.Store;
  const U = NASCAR.UI;
  const M = NASCAR.MenuDia; // pintor compartido del menú del día

  /* Raíz de esta vista.
     En la versión de varios archivos no existe [data-vista], así que la raíz
     es todo el documento y todo funciona como siempre. En la versión de un
     solo archivo (nascar-movil.html) las tres pantallas viven en el mismo
     documento y comparten nombres de id, por eso cada controlador limita sus
     búsquedas y sus eventos a su propio contenedor. */
  const RAIZ = document.querySelector('[data-vista="publico"]') || document;
  const EVENTOS = RAIZ === document ? document.body : RAIZ;
  const $ = (sel) => U.$(sel, RAIZ);
  const $$ = (sel) => U.$$(sel, RAIZ);

  /* El carrito es de ESTA empresa: con su código en la clave, y sin nada
     que no sea de una de sus sedes. Antes la clave era la misma para todos
     los restaurantes: quien abría dos portales en la misma pestaña llevaba
     el carrito del primero al segundo, y el pedido salía para el primero. */
  const empresaPortal = (NASCAR.BACKEND && NASCAR.BACKEND.empresa) ||
    (S.empresaActivaId ? S.empresaActivaId() : '') || 'local';
  const carrito = U.Carrito('domicilio.' + empresaPortal, function (it) {
    // Se pregunta cada vez: las sedes pueden llegar después de crear el carrito
    const propias = S.getSucursales({ todas: true }).map((s) => Number(s.id));
    return !it.sucursalId || !propias.length || propias.indexOf(Number(it.sucursalId)) >= 0;
  });
  // El de antes (clave sin empresa) ya no se lee: se borra para no dejarlo colgado
  try { sessionStorage.removeItem('nascar.carrito.domicilio'); } catch (e) { /* sin almacenamiento */ }

  let categoriaActiva = 'todos';
  let paso = 'carrito'; // carrito | datos | pago | listo
  let borrador = {
    sucursalId: U.sucursalPorDefectoId(),
    nombre: '',
    telefono: '',
    direccion: '',
    zona: '',
    /* 'domicilio' o 'recoger'. Decide qué campos se piden, si hay costo de
       entrega y con qué tipo nace el pedido. */
    entrega: 'domicilio',
    notas: '',
    metodoPago: 'efectivo',
    pagaCon: '',
    referencia: '',
    comprobante: null, // { dataUrl, nombreArchivo, pesoKB }
  };
  let ultimoPedido = null;
  /* Por qué no se pudo reportar el pago del último pedido, si pasó. */
  let avisoPago = '';

  /* Unidad / local en la que pide el cliente. Cada unidad tiene su carta y
     su menú del día: el portal muestra UNA a la vez, nunca mezcladas. Se
     llega a ella con ?unidad=ID (un enlace por local) o eligiéndola aquí,
     y se recuerda en la dirección de la página. */
  /* EL ENLACE DE UNA SEDE (domicilios por sede):
       /taseca/<empresa>/sede/<id>   ·   <subdominio>/sede/<id>   ·   ?sede=<id>
     Con él, el portal es SÓLO de esa sede: no se ofrece elegir ni cambiarse
     a otra, y la lista de locales muestra sólo ésta. Así el cliente no se
     confunde y el domicilio no le llega a la sede que no es. Sin él, el
     portal sigue como siempre (se escoge el local). El panel no cambia. */
  const sedePedida = sedeDeURL();
  const sedeFija = sedePedida && S.getSucursales().some((s) => Number(s.id) === sedePedida) ? sedePedida : null;
  /* Un enlace con una sede que NO es de esta empresa (otra empresa en la
     ruta, o una sede que ya no existe): antes caía callado en la primera
     sede y parecía que todos los enlaces llevaban al mismo sitio. Ahora se
     dice, y se ofrecen las sedes que sí hay. */
  const sedeErrada = !!sedePedida && !sedeFija;

  function sedeDeURL() {
    const m = /\/sede\/(\d+)\/?$/.exec(location.pathname || '');
    return Number(m ? m[1] : U.paramURL('sede', null)) || null;
  }

  /* EL ENLACE GENERAL NO TOMA PEDIDOS si la empresa tiene más de una sede:
     sólo pregunta desde cuál y lleva a su enlace. Así todos los pedidos
     entran por el enlace de UNA sede y ninguno le llega a la que no es.
     Con una sola sede el enlace general sigue como siempre. */
  function enlaceDeSede(id) {
    if (NASCAR.Backend && NASCAR.Backend.esDeEsteEquipo((location.hostname || '').toLowerCase())) {
      // En el equipo (sin el servidor de rutas) va como ?sede=
      const url = new URL(location.href);
      url.searchParams.delete('unidad');
      url.searchParams.set('sede', String(id));
      return url.pathname + url.search;
    }
    const base = (NASCAR.rutaDe ? NASCAR.rutaDe('publico') : '/').replace(/\/+$/, '');
    return base + '/sede/' + id;
  }

  function pedirEleccionDeSede() {
    const sedes = S.getSucursales();
    if (sedeFija || (sedes.length < 2 && !sedeErrada)) return false;
    const empresa = (S.getEmpresaActual && S.getEmpresaActual()) || {};
    const fondo = document.createElement('div');
    fondo.className = 'modal-fondo is-in';
    fondo.setAttribute('role', 'dialog');
    fondo.setAttribute('aria-modal', 'true');
    fondo.innerHTML =
      '<div class="modal" style="max-width:560px">' +
      '<header class="modal__head"><h3>' +
      (sedeErrada ? 'Este enlace no es de una sede de ' + U.esc(empresa.nombre || 'este restaurante')
                  : '¿Desde qué sede quieres pedir?') + '</h3></header>' +
      '<div class="modal__body">' +
      (sedeErrada
        ? '<p class="mini" style="margin-top:0">La sede ' + U.esc(String(sedePedida)) + ' no existe aquí: ' +
          'revisa que el enlace sea el que te compartió el restaurante. ' +
          (sedes.length > 1 ? 'Estas son sus sedes:' : 'Esta es su sede:') + '</p>'
        : '<p class="mini tenue" style="margin-top:0">Cada sede tiene su propio enlace, su carta y sus zonas de domicilio. ' +
          'Escoge la que te queda más cerca.</p>') +
      sedes.map((s) =>
        '<a class="caja-datos" href="' + U.esc(enlaceDeSede(s.id)) + '" ' +
        'style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:10px;text-decoration:none;color:inherit">' +
        '<span><b>' + U.esc(s.nombre) + '</b>' +
        (s.direccion ? '<br><span class="mini tenue">📍 ' + U.esc(s.direccion) + (s.ciudad ? ' · ' + U.esc(s.ciudad) : '') + '</span>' : '') +
        (s.telefono ? '<br><span class="mini tenue">📞 ' + U.esc(s.telefono) + '</span>' : '') +
        '</span><span class="btn btn--rojo btn--sm">Pedir aquí</span></a>').join('') +
      '</div></div>';
    document.body.appendChild(fondo);
    document.body.style.overflow = 'hidden';
    return true;
  }

  let unidadPortal = unidadInicial();

  function unidadInicial() {
    if (sedeFija) return sedeFija;
    const activas = S.getSucursales();
    const pedida = Number(U.paramURL('unidad', null));
    if (pedida && activas.some((s) => Number(s.id) === pedida)) return pedida;
    return activas.length ? Number(activas[0].id) : null;
  }

  function recordarUnidadEnURL() {
    if (sedeFija) return; // el enlace de la sede ya lo dice
    try {
      const url = new URL(location.href);
      url.searchParams.set('unidad', String(unidadPortal));
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (e) {
      /* archivo local o navegador que no lo permite: se elige igual */
    }
  }

  /* Cambiar de local. Si el pedido ya tiene productos de otro, se avisa:
     cada pedido sale de UNA sola unidad. */
  function cambiarUnidadPortal(nuevaId, despues) {
    nuevaId = Number(nuevaId);
    if (sedeFija && nuevaId !== sedeFija) return; // el enlace es de una sola sede
    if (!nuevaId || nuevaId === Number(unidadPortal)) {
      if (despues) despues();
      return;
    }
    const aplicar = function () {
      unidadPortal = nuevaId;
      borrador.sucursalId = nuevaId;
      borrador.zona = '';
      categoriaActiva = 'todos';
      recordarUnidadEnURL();
      pintarUnidadPortal();
      if (despues) despues();
    };

    const delPedido = sucursalObligatoria();
    if (delPedido && delPedido !== nuevaId && carrito.items().length) {
      pintarSelectorSucursalDia(); // el selector vuelve a la actual mientras se decide
      return U.confirmar(
        'Tu pedido tiene productos de ' + U.sucursal(delPedido).nombre + '. Cada pedido sale de una sola ' +
          'unidad: si cambias a ' + U.sucursal(nuevaId).nombre + ' se vacía. ¿Continuar?',
        function () {
          carrito.vaciar();
          aplicar();
        },
        'Sí, cambiar de local'
      );
    }
    aplicar();
  }

  function pintarUnidadPortal() {
    pintarSelectorSucursalDia();
    pintarDia();
    pintarFiltros();
    pintarCarta();
    pintarSucursales();
    pintarPie();
  }

  /* =================================================================
     MENÚ DEL DÍA
     ================================================================= */
  function pintarSelectorSucursalDia() {
    const sel = $('#filtroSucursalDia');
    // En el enlace de una sede no se escoge local: queda la fecha y ya
    const campo = sel.closest('.campo');
    if (campo) campo.hidden = !!sedeFija;
    const activas = S.getSucursales();
    if (!activas.some((s) => Number(s.id) === Number(unidadPortal)))
      unidadPortal = activas.length ? Number(activas[0].id) : null;
    sel.innerHTML = activas
      .map(
        (s) =>
          '<option value="' + s.id + '"' + (Number(s.id) === Number(unidadPortal) ? ' selected' : '') + '>' +
          S.getTipoNegocio(s.tipoNegocio).icono + ' ' + U.esc(s.nombre) + '</option>'
      )
      .join('');
    sel.value = unidadPortal ? String(unidadPortal) : '';
  }

  /* Cada sucursal publica UNA modalidad —menú armado o menú del chef— y
     getMenuPublico() dice cuál y con qué. Aquí sólo se pinta; el dibujo
     de las tarjetas es el mismo de la mesa y del mesero (js/menu-dia.js). */
  /* Hay locales que NO llevan menú del día: un bar, una arepera. En ellos
     la sección no se muestra, igual que la carta en los que trabajan sólo
     con menú.

     Ojo con la diferencia, que es toda la gracia: «esta unidad no lleva
     menú del día» no es lo mismo que «hoy todavía no lo han publicado».
     Lo segundo sí se dice —el cliente puede volver mañana—; lo primero se
     esconde, porque si no se queda esperando algo que no existe. Quién es
     quién lo decide S.manejaMenuDia() mirando los datos. */
  function sinMenuDia() {
    if (!unidadPortal) return true;
    if (S.manejaMenuDia(unidadPortal)) return false;

    /* No lleva menú del día. Se esconde SÓLO si queda la carta: en un
       local sin carta y sin menú, esconder esto deja el portal sin nada
       que pedir y sin una palabra que lo explique, que es peor que el
       problema que vinimos a arreglar. Ahí el mensaje se queda, porque
       es lo único que le dice al cliente qué está pasando. */
    return !sinCarta();
  }

  function pintarDia() {
    const cont = $('#listaDia');

    const oculta = sinMenuDia();
    const seccion = $('#dia');
    if (seccion) seccion.hidden = oculta;
    // Los enlaces del menú y del hero tampoco llevan a ninguna parte
    $$('a[href="#dia"]').forEach((a) => (a.hidden = oculta));
    if (oculta) return;

    const suc = unidadPortal ? U.sucursal(unidadPortal) : null;
    const menu = suc ? S.getMenuPublico(S.hoy(), suc.id) : null;
    const html = menu ? M.tarjetas(menu, { sucursal: suc, clave: 'pub' }) : '';

    /* El encabezado sale de la configuración de la unidad, no del HTML:
       el administrador lo cambia desde el panel (ver getTextoMenuDia). */
    const texto = menu ? menu.texto : S.getTextoMenuDia(S.hoy(), unidadPortal);
    if ($('#tituloDia')) $('#tituloDia').textContent = texto.titulo;
    if ($('#mensajeDia')) $('#mensajeDia').textContent = texto.mensaje;

    if (!html) {
      cont.innerHTML =
        '<div class="vacio" style="grid-column:1/-1">' +
        '<div class="vacio__ico">🍽️</div>' +
        '<h3>Todavía no publicamos el menú de hoy' + (suc ? ' en ' + U.esc(suc.nombre) : '') + '</h3>' +
        '<p>El menú del día se publica cada mañana.' +
        (sinCarta() ? '' : ' Mientras tanto, la carta está disponible.') + '</p>' +
        (sinCarta() ? '' : '<a href="#carta" class="btn btn--fantasma btn--sm">Ir a la carta</a>') +
        '</div>';
      return;
    }

    M.pintar(cont, html);
  }

  /* =================================================================
     CARTA
     ================================================================= */
  function pintarFiltros() {
    const cont = $('#filtrosCarta');
    // Las categorías de la unidad elegida, no las de toda la empresa
    const deUnidad = unidadPortal ? S.getCategorias({ sucursalId: unidadPortal }) : [];
    if (categoriaActiva !== 'todos' && !deUnidad.some((c) => c.id === categoriaActiva)) categoriaActiva = 'todos';
    // El emblema es el del motivo de la empresa; sin motivo propio, un punto
    const cats = [{ id: 'todos', nombre: 'Todo', icono: S.emblema() || '•' }].concat(deUnidad);
    cont.innerHTML = cats
      .map(
        (c) =>
          '<button class="chip' +
          (c.id === categoriaActiva ? ' is-activo' : '') +
          '" data-cat="' + c.id + '">' + c.icono + ' ' + U.esc(c.nombre) + '</button>'
      )
      .join('');

    if (cont.dataset.listo === '1') return; // el manejador se pone una sola vez
    cont.dataset.listo = '1';
    cont.addEventListener('click', function (e) {
      const b = e.target.closest('[data-cat]');
      if (!b) return;
      categoriaActiva = b.dataset.cat;
      $$('.chip', cont).forEach((c) => c.classList.toggle('is-activo', c === b));
      pintarCarta();
    });
  }

  /* Hay locales que no llevan carta: los restaurantes trabajan sólo con
     el menú del día. En ellos la sección de carta no se muestra, en vez de
     quedar vacía. */
  function sinCarta() {
    return !unidadPortal || S.getCarta({ sucursalId: unidadPortal }).length === 0;
  }

  function pintarCarta() {
    const cont = $('#listaCarta');
    const oculta = sinCarta();
    const seccion = $('#carta');
    if (seccion) seccion.hidden = oculta;
    // Los enlaces a la carta tampoco tienen a dónde llevar
    $$('a[href="#carta"]').forEach((a) => (a.hidden = oculta));
    if (oculta) return;

    let platos = S.getCarta({ sucursalId: unidadPortal });
    if (categoriaActiva !== 'todos') platos = platos.filter((p) => p.cat === categoriaActiva);

    if (!platos.length) {
      cont.innerHTML = '<div class="vacio" style="grid-column:1/-1">Sin platos en esta categoría.</div>';
      return;
    }

    const etiquetas = {
      popular: ['badge--rojo', '★ El más pedido'],
      nuevo: ['badge--azul', 'Nuevo'],
      picante: ['badge--ambar', '🌶 Picante'],
      compartir: ['badge--azul', 'Para compartir'],
    };

    /* El emoji de cada categoría, para los platos que no tienen foto. */
    const iconos = {};
    S.getCategorias({ sucursalId: unidadPortal }).forEach(function (c) {
      iconos[c.id] = c.icono;
    });

    /* La tarjeta la arma U.tarjetaPlato: es la misma del portal y de la
       pantalla de mesa, y vivía copiada en los dos sitios. */
    cont.innerHTML = platos
      .map((p) => U.tarjetaPlato(p, { etiqueta: etiquetas[p.tag], icono: iconos[p.cat],
        conMaximo: recibeDomicilios(U.sucursal(unidadPortal)) }))
      .join('');
    U.revisarDescripciones(cont);
  }

  /* =================================================================
     SUCURSALES
     ================================================================= */
  /* Los locales que se muestran: en el enlace de una sede, sólo ésa. */
  function sucursalesVisibles() {
    return sedeFija ? NASCAR.SUCURSALES.filter((s) => Number(s.id) === sedeFija) : NASCAR.SUCURSALES;
  }

  function pintarSucursales() {
    if (sedeFija) {
      const seccion = $('#sucursales');
      const h2 = seccion && seccion.querySelector('h2');
      const p = seccion && seccion.querySelector('.titulo-seccion p');
      if (h2) h2.textContent = 'Nuestro local';
      if (p) p.textContent = 'Tu pedido sale de este local.';
    }
    $('#listaSucursales').innerHTML = sucursalesVisibles().map(function (s, i) {
      const tipo = S.getTipoNegocio(s.tipoNegocio);
      const elegida = Number(s.id) === Number(unidadPortal);
      return (
        '<article class="sucursal sucursal--' + (s.color || 'azul') + '">' +
        '<div class="sucursal__cinta"></div>' +
        '<div class="sucursal__cuerpo">' +
        '<span class="sucursal__num">' + String(i + 1).padStart(2, '0') + '</span>' +
        '<span class="sucursal__tipo">' + tipo.icono + ' ' + U.esc(tipo.nombre) + '</span>' +
        '<h3>' + U.esc(s.nombre) + '</h3>' +

        (s.direccion
          ? '<div class="dato"><span class="dato__ico">📍</span><span>' + U.esc(s.direccion) +
            '<br><span class="tenue mini">' + U.esc(s.ciudad || '') + '</span></span></div>'
          : '') +
        (s.horario ? '<div class="dato"><span class="dato__ico">🕐</span><span>' + U.esc(s.horario) + '</span></div>' : '') +
        (s.telefono ? '<div class="dato"><span class="dato__ico">📞</span><span>' + U.esc(s.telefono) + '</span></div>' : '') +
        (s.mesas ? '<div class="dato"><span class="dato__ico">🪑</span><span>' + s.mesas + ' mesas</span></div>' : '') +
        (recibeDomicilios(s)
          ? ''
          : '<div class="dato"><span class="dato__ico">🛵</span><span class="ambar">Domicilios pausados por ahora' +
            (puedeRecoger(s) ? ' · puedes pedir para recoger' : '') + '</span></div>') +

        ((s.zonas || []).length && recibeDomicilios(s)
          ? '<div class="zonas"><h4>Zonas de domicilio</h4>' +
            (S.pedidoMinimo(s)
              ? '<div class="zona"><span class="tenue mini">Pedido mínimo</span><b>' + U.money(S.pedidoMinimo(s)) + '</b></div>'
              : '') +
            s.zonas
              .map(
                (z) =>
                  '<div class="zona"><span>' + U.esc(z.nombre) + '</span>' +
                  '<b>' + U.money(z.costo) + '</b></div>'
              )
              .join('') +
            '</div>'
          : '') +

        '<div class="fila mt-16">' +
        (sedeFija
          ? ''
          : elegida
          ? '<span class="badge badge--verde">✓ Estás pidiendo aquí</span>'
          : '<button class="btn btn--rojo btn--sm" data-pedir-suc="' + s.id + '">Pedir aquí</button>') +
        (s.mapa ? '<a class="btn btn--fantasma btn--sm" href="' + s.mapa + '" target="_blank" rel="noopener">Cómo llegar</a>' : '') +
        '</div>' +

        '</div></article>'
      );
    }).join('');
  }

  function pintarPie() {
    $('#pieSucursales').innerHTML = sucursalesVisibles().map(
      (s) =>
        '<li><b>' + U.esc(s.corto) + '</b><br><span class="mini">' + U.esc(s.direccion) + '<br>' + U.esc(s.telefono) + '</span></li>'
    ).join('');
    const cfg = S.getConfig();
    $('#pieNit').textContent = 'NIT ' + cfg.pago.nit;
    $('#statPlatos').textContent = (unidadPortal ? S.getCartaDisponible(unidadPortal).length : 0) + '+';
    // Cuántos locales hay abiertos: sale de las unidades activas, no del HTML
    if ($('#statLocales')) $('#statLocales').textContent = sedeFija ? 1 : S.getSucursales().length;
    const nombreUnidad = $('#unidadPortalNombre');
    if (nombreUnidad) nombreUnidad.textContent = unidadPortal ? U.sucursal(unidadPortal).nombre : '—';

    /* Textos de marca configurables desde el panel.

       El LOGOTIPO queda fuera aunque lleve data-marca: lo pinta
       js/tema.js y puede ser una imagen, así que escribirle el nombre
       encima la borraría. El del pie se veía en texto por esto. */
    $$('[data-marca]').forEach(function (n) {
      if (n.classList.contains('logo__marca')) return;
      n.textContent = cfg.marca;
    });
    personalizarPortal(cfg);
  }

  /* =================================================================
     EL PORTAL ES UN LIENZO

     Nada de lo que se lee aquí está escrito en el HTML: todo sale de la
     empresa que se está mostrando (⚙️ Configuración y sus unidades). Un
     negocio recién creado ve su propio nombre y los huecos que aún no ha
     llenado simplemente NO aparecen, en vez de enseñar los textos de otro.
     ================================================================= */
  function mostrarSi(nodo, valor, donde) {
    if (!nodo) return;
    const hay = !!String(valor || '').trim();
    nodo.classList.toggle('oculto', !hay);
    if (!hay) return;
    const destino = donde ? nodo.querySelector(donde) : nodo;
    if (destino) destino.textContent = valor;
  }

  /* El eslogan como titular: las dos últimas palabras se resaltan, que es
     lo que le da el aire de portada. Con una sola palabra, va entera. */
  function titularDe(eslogan) {
    const palabras = String(eslogan || '').trim().split(/\s+/).filter(Boolean);
    if (!palabras.length) return '';
    const ultima = palabras.pop();
    const penultima = palabras.length ? palabras.pop() : '';
    const principio = palabras.join(' ');
    return (
      (principio ? U.esc(principio) + '<br>' : '') +
      (penultima ? '<span class="linea-rojo">' + U.esc(penultima) + '</span> ' : '') +
      '<span class="linea-contorno">' + U.esc(ultima) + '</span>'
    );
  }

  /* "Lunes a Domingo · 11:00 a.m. – 10:00 p.m." → "11:00 a.m. – 10:00 p.m."
     En una cifra del hero no cabe la frase entera. */
  function horarioCorto(texto) {
    const partes = String(texto || '').split('·');
    return (partes[partes.length - 1] || '').trim();
  }

  function ciudadDeLaEmpresa() {
    const unidades = S.getSucursales();
    const ciudades = unidades.map((u) => (u.ciudad || '').trim()).filter(Boolean);
    return ciudades.length ? ciudades[0] : '';
  }

  function personalizarPortal(cfg) {
    const unidades = S.getSucursales();
    const ciudad = ciudadDeLaEmpresa();

    // Titular y descripción
    const titular = $('#heroTitular');
    if (titular) {
      titular.innerHTML = titularDe(cfg.eslogan || cfg.marca);
      titular.classList.toggle('oculto', !titular.innerHTML);
    }
    mostrarSi($('#heroTexto'), cfg.descripcion);

    // "Cuatro locales en Bogotá", contando las que hay de verdad
    const n = unidades.length;
    const etiqueta = n
      ? n + (n === 1 ? ' local' : ' locales') + (ciudad ? ' en ' + ciudad : '')
      : '';
    mostrarSi($('#heroEtiqueta'), etiqueta, '[data-texto]');

    // Cifras: lo que diga la configuración, y si no dice nada no se muestran
    mostrarSi($('#datoDomicilio'), (cfg.tiempos || {}).domicilio, '[data-texto]');
    mostrarSi($('#datoHorario'), horarioCorto((cfg.contacto || {}).horarioGeneral), '[data-texto]');

    // Pie
    const tipo = unidades.length ? S.getTipoNegocio(unidades[0].tipoNegocio) : null;
    mostrarSi($('#pieTipo'), tipo ? tipo.nombre : '');
    mostrarSi($('#pieDescripcion'), cfg.descripcion);
    const emblema = S.emblema();
    mostrarSi($('#pieCiudad'), ciudad ? (emblema ? 'Hecho con ' + emblema + ' en ' : 'Hecho en ') + ciudad : '');
    const nit = $('#pieNit');
    if (nit) {
      const valor = ((cfg.pago || {}).nit || '').trim();
      nit.textContent = valor ? 'NIT ' + valor : '';
    }

    // La pantalla de mesa, de la primera unidad de ESTA empresa
    const verMesa = $('#verPantallaMesa');
    if (verMesa) {
      const suc = unidades[0];
      verMesa.classList.toggle('oculto', !suc);
      if (suc) {
        const base = NASCAR.rutaDe ? NASCAR.rutaDe('mesa') : 'mesa.html';
        verMesa.setAttribute('href', base + '?suc=' + suc.id + '&mesa=1');
      }
    }

    /* Cómo se paga: los métodos activos de ESTA empresa, y las cuentas que
       tenga registradas. Sin métodos, el paso no promete nada. */
    const comoSeLlama = { efectivo: 'Efectivo', datafono: 'Datáfono', transferencia: 'Transferencia' };
    const metodos = S.metodosDeSede(unidadPortal || null)
      .map((m) => comoSeLlama[m.id] || m.nombre);
    // (65) Las cuentas de la sede del enlace, y sólo de los métodos que ofrece
    const enSede = S.metodosDeSede(unidadPortal || null).map((m) => m.id);
    const cuentas = [['nequi', 'Nequi'], ['daviplata', 'Daviplata'], ['transferencia', 'Bancolombia']]
      .filter((c) => (c[0] === 'transferencia' || enSede.indexOf(c[0]) >= 0) &&
                     S.cuentaDeSede(unidadPortal || null, c[0]).numero)
      .map((c) => c[1]);
    const pagos = metodos.length
      ? metodos.join(', ') + (cuentas.length ? ' (' + cuentas.join(' / ') + ')' : '') + '.'
      : '';
    mostrarSi($('#pasoPagos'), pagos || 'Se acuerda al confirmar el pedido.');

    // Lo que ve el navegador y lo que se comparte por WhatsApp
    const resumen = cfg.descripcion || cfg.eslogan || '';
    if (cfg.marca) document.title = cfg.marca + (cfg.eslogan ? ' · ' + cfg.eslogan : '');
    const meta = document.querySelector('meta[name="description"]');
    if (meta && resumen) meta.setAttribute('content', resumen);
    const og = document.querySelector('meta[property="og:title"]');
    if (og) og.setAttribute('content', cfg.marca + (cfg.eslogan ? ' · ' + cfg.eslogan : ''));
    const ogd = document.querySelector('meta[property="og:description"]');
    if (ogd && resumen) ogd.setAttribute('content', resumen);
  }

  /* =================================================================
     CARRITO — apertura / cierre
     ================================================================= */
  function abrirCarrito() {
    $('#carrito').classList.add('is-abierto');
    $('#carritoFondo').classList.add('is-abierto');
    document.body.style.overflow = 'hidden';
  }
  function cerrarCarrito() {
    $('#carrito').classList.remove('is-abierto');
    $('#carritoFondo').classList.remove('is-abierto');
    document.body.style.overflow = '';
    if (paso === 'listo') {
      olvidarListo();
      carrito.vaciar();
      borrador.comprobante = null;
      borrador.referencia = '';
      paso = 'carrito';
      pintarCarrito();
    }
  }

  /* La unidad del pedido: la de los productos que ya están en el carrito.
     Cada pedido sale de UNA sola unidad. */
  function sucursalObligatoria() {
    const it = carrito.items().find((x) => x.sucursalId);
    return it ? Number(it.sucursalId) : null;
  }

  function agregarDelDia(platoId, boton) {
    const p = S.getPlatosDia(S.hoy()).find((x) => x.id === platoId);
    if (!p) return U.toast('Ese plato ya no está disponible.', 'error');
    // Sólo si es lo que su sucursal publica hoy (menú del chef, disponible)
    const menu = S.getMenuPublico(S.hoy(), p.sucursalId);
    if (!menu.platos.some((x) => x.id === p.id))
      return U.toast('Ese plato ya no está disponible.', 'error');

    const fijada = sucursalObligatoria();
    if (fijada && fijada !== Number(p.sucursalId)) {
      return U.toast(
        'Tu pedido ya tiene productos de ' + U.sucursal(fijada).nombre +
          '. Cada pedido sale de una sola unidad.',
        'error'
      );
    }

    /* Si el menú del chef deja elegir acompañamientos, se leen de la tarjeta
       de ESTE plato y se exigen los obligatorios antes de agregar. Si no, el
       plato entra completo como siempre. */
    if (menu.pideAcompanamientos) {
      const tarjeta = boton && boton.closest ? boton.closest('.plato-dia') : null;
      const sel = M.leerSeleccion(tarjeta, menu, p.id);
      if (!sel.ok) return U.toast('Te falta elegir: ' + sel.faltan.join(', ') + '.', 'error');
      carrito.agregar(M.itemChef(menu, p, sel.elegidas), 1);
    } else {
      carrito.agregar({
        refId: p.id,
        nombre: p.nombre + ' (menú del día)',
        precio: p.precio,
        origen: 'dia',
        sucursalId: p.sucursalId,
      }, 1);
    }

    borrador.sucursalId = Number(p.sucursalId);
    U.toast(p.nombre + ' agregado a tu pedido.');
    abrirCarrito();
  }

  /* Menú armado: se lee lo elegido en la tarjeta, se exigen las categorías
     obligatorias y entra al carrito como una línea con su detalle. */
  function agregarArmado(boton) {
    const tarjeta = boton.closest('[data-armado]');
    if (!tarjeta) return;
    const sucId = Number(tarjeta.dataset.sucursal);
    const menu = S.getMenuPublico(S.hoy(), sucId);
    if (!menu.armado || menu.menuId !== tarjeta.dataset.armado)
      return U.toast('Ese menú ya no está disponible.', 'error');

    const sel = M.leerSeleccion(tarjeta, menu);
    if (!sel.ok) return U.toast('Te falta elegir: ' + sel.faltan.join(', ') + '.', 'error');

    const fijada = sucursalObligatoria();
    if (fijada && fijada !== sucId) {
      return U.toast(
        'Tu pedido ya tiene productos de ' + U.sucursal(fijada).nombre +
          '. Cada pedido sale de una sola unidad.',
        'error'
      );
    }

    carrito.agregar(M.itemArmado(menu, sel.elegidas), 1);
    borrador.sucursalId = sucId;
    U.toast(menu.armado.nombre + ' agregado a tu pedido.');

    /* El configurador queda limpio y ofrece "Agregar otro menú": dos
       personas de la misma mesa piden combinaciones distintas. No se abre
       el carrito para no tapar ese paso. */
    M.agregado(tarjeta, menusEnElCarrito());
  }

  function menusEnElCarrito() {
    return carrito
      .items()
      .filter((x) => x.origen === 'armado')
      .reduce((n, x) => n + x.cantidad, 0);
  }

  function agregarDeCarta(platoId) {
    const p = unidadPortal ? S.getCarta({ sucursalId: unidadPortal }).find((x) => x.id === platoId) : null;
    if (!p || !p.disponible) return U.toast('Ese plato no está disponible.', 'error');

    const fijada = sucursalObligatoria();
    if (fijada && fijada !== Number(unidadPortal))
      return U.toast(
        'Tu pedido es de ' + U.sucursal(fijada).nombre + '. Cada pedido sale de una sola unidad.',
        'error'
      );

    if (!esRecogerEn(unidadPortal) && !U.cabeEnPedido(carrito.items(), p.id, p.nombre)) return;

    // (58) Si deja elegir (la gaseosa del combo), el cliente elige primero
    U.elegirCambios(p, function (r) {
      carrito.agregar(
        U.conCambios({ refId: p.id, nombre: p.nombre, precio: p.precio, origen: 'carta', sucursalId: Number(unidadPortal) }, r),
        1
      );
      borrador.sucursalId = Number(unidadPortal);
      U.toast(p.nombre + ' agregado a tu pedido.');
    });
  }

  /* =================================================================
     CARRITO — render por pasos
     ================================================================= */
  function pintarCarrito() {
    const items = carrito.items();
    const n = carrito.cantidad();

    const badge = $('#carritoN');
    badge.textContent = n;
    badge.classList.toggle('oculto', n === 0);

    const titulos = {
      carrito: 'Tu pedido',
      datos: 'Datos de entrega',
      pago: 'Método de pago',
      listo: '¡Pedido enviado!',
    };
    $('#carritoTitulo').textContent = titulos[paso];

    if (paso === 'carrito') return pintarPasoCarrito(items);
    if (paso === 'datos') return pintarPasoDatos();
    if (paso === 'pago') return pintarPasoPago();
    if (paso === 'listo') return pintarPasoListo();
  }

  function barraPasos(indice) {
    return (
      '<div class="pasos-nav">' +
      [0, 1, 2].map((i) => '<div class="' + (i <= indice ? 'is-activo' : '') + '"></div>').join('') +
      '</div>'
    );
  }

  /* --- Paso 1: lista de productos ------------------------------- */
  function pintarPasoCarrito(items) {
    const cuerpo = $('#carritoItems');
    const pie = $('#carritoPie');

    if (!items.length) {
      cuerpo.innerHTML =
        '<div class="vacio" style="border:0;padding:52px 10px">' +
        '<div class="vacio__ico">🛒</div>' +
        '<h3>Tu pedido está vacío</h3>' +
        '<p class="mini">Agrega platos de la carta o del menú del día.</p>' +
        '</div>';
      pie.innerHTML = '<button class="btn btn--fantasma btn--bloque" data-accion="cerrar-carrito">Seguir viendo</button>';
      return;
    }

    cuerpo.innerHTML = items
      .map(function (it, i) {
        return (
          '<div class="ci">' +
          '<div class="ci__nombre">' + U.esc(it.nombre) + '</div>' +
          '<div class="ci__precio">' + U.money(it.precio * it.cantidad) + '</div>' +
          (it.detalle ? '<div class="ci__notas ci__detalle">🍽️ ' + U.esc(it.detalle) + '</div>' : '') +
          (it.notas ? '<div class="ci__notas">📝 ' + U.esc(it.notas) + '</div>' : '') +
          '<div class="ci__ctrl">' +
          '<div class="qty">' +
          '<button data-menos="' + i + '" aria-label="Quitar uno">−</button>' +
          '<span>' + it.cantidad + '</span>' +
          '<button data-mas="' + i + '" aria-label="Agregar uno">+</button>' +
          '</div>' +
          '<button class="btn btn--fantasma btn--xs" data-nota="' + i + '">📝 Nota</button>' +
          '<button class="ci__quitar" data-quitar="' + i + '">Quitar</button>' +
          '</div>' +
          '</div>'
        );
      })
      .join('');

    const sub = carrito.subtotal();
    const sucPie = U.sucursal(sucursalObligatoria() || unidadPortal);
    pie.innerHTML =
      (sucPie ? avisoSinDomicilio(sucPie) : '') +
      '<div class="totales">' +
      '<div><span>Subtotal (' + carrito.cantidad() + ' items)</span><span class="num">' + U.money(sub) + '</span></div>' +
      (hayZonas(sucPie) && recibeDomicilios(sucPie)
        ? '<div class="mini tenue"><span>El domicilio se calcula según tu zona</span></div>'
        : '') +
      '</div>' +
      '<button class="btn btn--rojo btn--bloque" data-accion="ir-datos"' +
      (sinEntrega(sucPie) ? ' disabled' : '') + '>Continuar →</button>' +
      '<button class="btn btn--fantasma btn--bloque mt-8" data-accion="vaciar">Vaciar pedido</button>';
  }

  /* --- Paso 2: datos de entrega --------------------------------- */
  function pintarPasoDatos() {
    const suc = U.sucursal(sucursalObligatoria() || unidadPortal || borrador.sucursalId);
    /* El barrio tiene que ser de ESTE local; si no hay ninguno elegido,
       el último que se usó en este equipo (casi siempre es el mismo). */
    if (hayZonas(suc)) {
      if (!(suc.zonas || []).some((z) => z.nombre === borrador.zona)) borrador.zona = '';
      if (!borrador.zona) borrador.zona = barrioRecordado(suc);
    }

    $('#carritoItems').innerHTML =
      barraPasos(0) +
      '<label class="campo"><span>Local que te atiende</span>' +
      '<select class="select" id="fSucursal" disabled>' +
      '<option value="' + suc.id + '" selected>' + U.esc(suc.nombre) + '</option>' +
      '</select>' +
      '<span class="mini tenue">Cada pedido sale de un solo local: el de los productos que elegiste.</span>' +
      '</label>' +

      selectorEntrega(suc) +

      '<label class="campo"><span>Tu nombre <i class="req">*</i></span>' +
      '<input class="input" id="fNombre" placeholder="Ej. Juan Pérez" value="' + U.esc(borrador.nombre) + '" autocomplete="name"></label>' +

      /* El celular se pide también para recoger: es por donde se avisa que
         ya está, y por donde se pregunta si alguien no aparece. */
      '<label class="campo"><span>Celular <i class="req">*</i></span>' +
      '<input class="input" id="fTelefono" inputmode="tel" placeholder="Ej. 3001234567" value="' + U.esc(borrador.telefono) + '" autocomplete="tel"></label>' +

      (esRecoger()
        ? dondeRecoger(suc)
        : /* La zona sólo se pide si el local tiene zonas configuradas. Sin
             zonas el domicilio no tiene costo ni pedido mínimo. */
          (hayZonas(suc) ? campoZona() : '') +
          '<label class="campo"><span>Dirección completa <i class="req">*</i></span>' +
          '<input class="input" id="fDireccion" placeholder="Cra. 10 # 20-30, apto 501, torre 2" value="' + U.esc(borrador.direccion) + '" autocomplete="street-address"></label>') +

      '<label class="campo"><span>' +
      (esRecoger() ? 'Algo que debamos saber' : 'Indicaciones para el domiciliario') + '</span>' +
      '<textarea class="textarea" id="fNotas" placeholder="' +
      (esRecoger() ? 'Sin cebolla, va a nombre de…, llego sobre las 7' : 'Portería, punto de referencia, timbre…') +
      '">' + U.esc(borrador.notas) + '</textarea></label>' +

      '<div id="avisoMinimo"></div>';

    $('#carritoPie').innerHTML =
      '<div class="totales" id="totalesDatos"></div>' +
      '<button class="btn btn--rojo btn--bloque" data-accion="ir-pago">Ir al pago →</button>' +
      '<button class="btn btn--fantasma btn--bloque mt-8" data-accion="volver-carrito">← Volver al pedido</button>';

    const recalcular = function () {
      leerFormularioDatos();
      pintarTotales('#totalesDatos');
      revisarMinimo();
    };
    ['#fSucursal', '#fZona'].forEach((s) => $(s) && $(s).addEventListener('change', function () {
      leerFormularioDatos();
      if (this.id === 'fSucursal') return pintarCarrito(); // cambian las zonas
      recalcular();
    }));
    ['#fNombre', '#fTelefono', '#fDireccion', '#fNotas'].forEach(
      (s) => $(s) && $(s).addEventListener('input', leerFormularioDatos)
    );

    /* Barrio: se escribe, se toca y queda elegido; «Cambiar» lo suelta */
    const caja = $('#zonaCaja');
    if (caja) {
      const elegir = function (nombre) {
        borrador.zona = nombre;
        $('#fZona').value = nombre;
        if (nombre) recordarBarrio(suc, nombre);
        pintarZona(suc);
        recalcular();
      };
      pintarZona(suc);
      caja.addEventListener('click', function (e) {
        const op = e.target.closest('[data-barrio]');
        if (op) return elegir(op.dataset.barrio);
        if (e.target.closest('[data-barrio-cambiar]')) {
          elegir('');
          const b = $('#fZonaBuscar');
          if (b) b.focus();
        }
      });
      caja.addEventListener('input', function (e) {
        if (e.target.id === 'fZonaBuscar') pintarListaZonas(suc);
      });
      /* Enter con lo escrito: se queda con el primero que coincide */
      caja.addEventListener('keydown', function (e) {
        if (e.target.id !== 'fZonaBuscar' || e.key !== 'Enter') return;
        e.preventDefault();
        const primero = e.target.value.trim() && zonasQueCoinciden(suc, e.target.value)[0];
        if (primero) elegir(primero.nombre);
      });
    }

    /* Cambiar entre domicilio y recoger cambia QUÉ campos hay, así que se
       vuelve a pintar el paso entero. Antes se lee lo escrito: si no, al
       cambiar de opción se perdería el nombre a medio escribir. */
    $$('[data-entrega]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (borrador.entrega === this.dataset.entrega) return;
        leerFormularioDatos();
        borrador.entrega = this.dataset.entrega;
        pintarPasoDatos();
      });
    });

    recalcular();
  }

  function leerFormularioDatos() {
    if (!$('#fNombre')) return;
    borrador.sucursalId = sucursalObligatoria() || Number(unidadPortal) || Number($('#fSucursal').value);
    borrador.nombre = $('#fNombre').value.trim();
    borrador.telefono = $('#fTelefono').value.trim();
    /* Un campo que no está en pantalla conserva lo que ya tenía. Al pasar
       a «recoger» desaparecen la zona y la dirección, y si el cliente se
       vuelve a domicilio no tiene que escribirlas otra vez. Lo que no vale
       es MANDARLAS en un pedido para recoger, y de eso se encarga
       confirmarPedido(). */
    if ($('#fZona')) borrador.zona = $('#fZona').value;
    if ($('#fDireccion')) borrador.direccion = $('#fDireccion').value.trim();
    borrador.notas = $('#fNotas').value.trim();
  }

  function hayZonas(suc) {
    return !!(suc && (suc.zonas || []).length);
  }

  /* --- Barrio de entrega ------------------------------------------------
     Antes era una lista desplegable con todos los barrios: con decenas de
     ellos, encontrar el propio en el celular era lo más lento del pedido.
     Ahora se escribe un pedazo del nombre (sin tildes ni mayúsculas) y se
     toca; sin escribir nada, la lista completa se puede recorrer. El
     último barrio elegido en este equipo queda listo para la próxima vez.
     El valor viaja en #fZona (oculto), como antes viajaba en el select. */
  const CLAVE_BARRIO = 'taseca.barrio.v1';

  function plano(t) {
    return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/^barrio\s+/, '').replace(/\s+/g, ' ').trim();
  }

  function barrioRecordado(suc) {
    try {
      const m = JSON.parse(localStorage.getItem(CLAVE_BARRIO) || '{}') || {};
      const nombre = m[suc.id];
      return (suc.zonas || []).some((z) => z.nombre === nombre) ? nombre : '';
    } catch (e) {
      return '';
    }
  }

  function recordarBarrio(suc, nombre) {
    try {
      const m = JSON.parse(localStorage.getItem(CLAVE_BARRIO) || '{}') || {};
      m[suc.id] = nombre;
      localStorage.setItem(CLAVE_BARRIO, JSON.stringify(m));
    } catch (e) {
      /* sin almacenamiento (modo privado): no se recuerda, y ya */
    }
  }

  function campoZona() {
    return (
      '<div class="campo" id="campoZona"><span>Barrio de entrega <i class="req">*</i></span>' +
      '<input type="hidden" id="fZona" value="' + U.esc(borrador.zona) + '">' +
      '<div id="zonaCaja"></div></div>'
    );
  }

  /* Primero los que tienen una palabra que EMPIEZA por lo escrito («mol» →
     Los Molinos), después los que lo contienen en cualquier parte. */
  function zonasQueCoinciden(suc, q) {
    const lista = (suc.zonas || []).slice().sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    const p = plano(q);
    if (!p) return lista;
    const empieza = [];
    const contiene = [];
    lista.forEach(function (z) {
      const n = plano(z.nombre);
      if (n.indexOf(p) === 0 || n.split(' ').some((w, i, ws) => ws.slice(i).join(' ').indexOf(p) === 0)) empieza.push(z);
      else if (n.indexOf(p) >= 0) contiene.push(z);
    });
    return empieza.concat(contiene);
  }

  function pintarZona(suc) {
    const caja = $('#zonaCaja');
    if (!caja) return;
    const z = (suc.zonas || []).find((x) => x.nombre === borrador.zona);
    if (z) {
      caja.innerHTML =
        '<div class="barrio-elegido">' +
        '<div><b>📍 ' + U.esc(z.nombre) + '</b><br><span class="mini tenue">Domicilio ' + U.money(z.costo) +
        (S.pedidoMinimo(suc) ? ' · pedido mínimo ' + U.money(S.pedidoMinimo(suc)) : '') + '</span></div>' +
        '<button type="button" class="btn btn--fantasma btn--xs" data-barrio-cambiar>Cambiar</button></div>';
      return;
    }
    caja.innerHTML =
      '<input class="input" id="fZonaBuscar" placeholder="Escribe tu barrio… ej. Molinos" ' +
      'autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">' +
      '<div class="barrio-lista" id="zonaLista"></div>';
    pintarListaZonas(suc);
  }

  function pintarListaZonas(suc) {
    const q = (($('#fZonaBuscar') || {}).value || '').trim();
    const lista = zonasQueCoinciden(suc, q);
    const wa = q ? U.enlaceWhatsApp(suc.id, 'Hola, ¿hacen domicilios al barrio ' + q + '?') : '';
    $('#zonaLista').innerHTML = lista.length
      ? lista
          .map(
            (z) =>
              '<button type="button" class="barrio-op" data-barrio="' + U.esc(z.nombre) + '">' +
              '<span>' + U.esc(z.nombre) + '</span><b>' + U.money(z.costo) + '</b></button>'
          )
          .join('')
      : '<p class="mini tenue barrio-nada">No encontramos «' + U.esc(q) + '». Prueba con otra parte del nombre' +
        (wa ? ', o <a href="' + U.esc(wa) + '" target="_blank" rel="noopener">pregúntanos por WhatsApp</a> si llegamos a tu barrio.' : '.') +
        '</p>';
  }

  /**
   * ¿Este local deja recoger el pedido en sitio?
   *
   * Se deduce de que tenga dirección. Si el local no dice dónde está, no
   * hay a dónde ir, y ofrecer «recoger» sería mandar al cliente a ninguna
   * parte.
   *
   * No es un interruptor por local: si algún día un local CON dirección
   * quiere trabajar sólo a domicilio, eso pide un campo nuevo en la
   * unidad (y su columna en la base). Hoy no hay ninguno así.
   */
  function puedeRecoger(suc) {
    return !!(suc && String(suc.direccion || '').trim());
  }

  /* Si el local elegido no permite recoger, la elección no vale: el
     cliente pudo marcarla en otro local y después cambiarse de local.
     Preguntando aquí, y no en cada sitio, no hay forma de que se escape
     un pedido «para recoger» en un local que no recoge. */
  function esRecoger() {
    return esRecogerEn(borrador.sucursalId);
  }
  function esRecogerEn(sucursalId) {
    const suc = U.sucursal(sucursalId);
    if (!puedeRecoger(suc)) return false;
    // Con los domicilios pausados (migración 57) lo único que queda es recoger
    return borrador.entrega === 'recoger' || !recibeDomicilios(suc);
  }

  /* ¿La sede está recibiendo domicilios? Se pausan desde el panel
     (Configuración → sedes → 🛵) cuando no hay quién reparta. */
  function recibeDomicilios(suc) {
    return S.recibeDomicilios ? S.recibeDomicilios(suc) : true;
  }

  /* Ni domicilio ni recoger: la sede pausó los domicilios y no tiene
     dirección a la que ir. No hay cómo entregar el pedido. */
  function sinEntrega(suc) {
    return !!suc && !recibeDomicilios(suc) && !puedeRecoger(suc);
  }

  function avisoSinDomicilio(suc) {
    if (recibeDomicilios(suc)) return '';
    return (
      '<div class="caja-datos" style="border-color:var(--ambar)">' +
      '<b class="ambar">🛵 ' + U.esc(suc.nombre) + ' no está recibiendo domicilios en este momento</b>' +
      '<p class="mini tenue" style="margin:4px 0 0">' +
      (puedeRecoger(suc)
        ? 'Puedes hacer tu pedido y pasar a recogerlo al local.'
        : 'Por ahora no podemos tomar tu pedido por aquí. Escríbenos o llámanos' +
          (suc.whatsapp || suc.telefono ? ' al <b>' + U.esc(suc.whatsapp || suc.telefono) + '</b>' : '') + '.') +
      '</p></div>'
    );
  }

  function zonaActual() {
    /* Quien recoge no tiene zona: ni costo de entrega ni pedido mínimo.
       Se corta aquí y no en los tres sitios que preguntan por la zona. */
    if (esRecoger()) return null;
    const suc = U.sucursal(borrador.sucursalId);
    return ((suc && suc.zonas) || []).find((z) => z.nombre === borrador.zona) || null;
  }

  /* Los dos botones de «¿cómo lo quieres?».

     Si el local no permite recoger no se pinta nada: un selector con una
     sola opción no es una elección, es ruido. */
  function selectorEntrega(suc) {
    // Domicilios pausados: no hay nada que elegir, se explica por qué
    if (!recibeDomicilios(suc)) return avisoSinDomicilio(suc);
    if (!puedeRecoger(suc)) return '';
    const op = function (id, ico, titulo, pie) {
      const activo = borrador.entrega === id;
      return (
        '<button type="button" class="entrega__op' + (activo ? ' is-activo' : '') +
        '" data-entrega="' + id + '" aria-pressed="' + activo + '">' +
        '<span class="entrega__ico">' + ico + '</span>' +
        '<b>' + titulo + '</b>' +
        '<span class="mini tenue">' + pie + '</span>' +
        '</button>'
      );
    };
    return (
      '<div class="campo"><span>¿Cómo lo quieres?</span>' +
      '<div class="entrega">' +
      op('domicilio', '🛵', 'Domicilio', 'Te lo llevamos') +
      op('recoger', '🥡', 'Recoger', 'Pasas por el local') +
      '</div></div>'
    );
  }

  /* Dónde y cuándo pasar. Ocupa el sitio de la zona y la dirección, que
     para recoger no se piden: la dirección es la del local y la pone el
     local, no el cliente. */
  function dondeRecoger(suc) {
    return (
      '<div class="caja-datos">' +
      '<b>Recoges en ' + U.esc(suc.nombre) + '</b>' +
      '<p class="mini tenue" style="margin:4px 0 0">' + U.esc(suc.direccion) +
      (suc.horario ? ' · ' + U.esc(suc.horario) : '') + '</p>' +
      '<p class="mini tenue" style="margin:4px 0 0">Te avisamos cuando esté listo. No se cobra domicilio.</p>' +
      '</div>'
    );
  }

  function costoDomicilio() {
    const z = zonaActual();
    return z ? z.costo : 0;
  }

  /* Lo que cobra el método de pago elegido. Lo calcula el store, no esta
     pantalla: la factura y el panel tienen que decir el mismo número. */
  function recargoPago() {
    return S.recargoDeMetodo(borrador.metodoPago, carrito.subtotal() + costoDomicilio());
  }

  /* El total del pedido que se está armando, en UN solo sitio: el aviso
     de las vueltas y la línea «Total» de abajo tienen que decir lo mismo
     o el cliente ve dos números distintos en la misma pantalla.

     No hace falta descontar el domicilio de quien recoge: zonaActual() ya
     devuelve null en ese caso, y costoDomicilio() sale 0. */
  function totalPedido() {
    return carrito.subtotal() + costoDomicilio() + recargoPago();
  }

  function pintarTotales(sel) {
    const cont = $(sel);
    if (!cont) return;
    const sub = carrito.subtotal();
    const dom = costoDomicilio();
    const rec = recargoPago();

    /* El recargo sólo se nombra si lo hay. Una línea en cero no informa,
       y plantea una pregunta —«¿me van a cobrar algo?»— justo cuando el
       cliente está decidiendo si confirma. */
    const metodo = (S.getConfig().metodosPago || []).find((m) => m.id === borrador.metodoPago);

    cont.innerHTML =
      '<div><span>Subtotal</span><span class="num">' + U.money(sub) + '</span></div>' +
      /* Quien recoge no paga entrega, así que la línea no aparece: un
         «Domicilio: $0» invita a preguntarse si hay letra pequeña. */
      (esRecoger()
        ? ''
        : '<div><span>Domicilio' + (borrador.zona ? ' · ' + U.esc(borrador.zona) : '') + '</span>' +
          '<span class="num">' +
          (borrador.zona ? U.money(dom) : hayZonas(U.sucursal(borrador.sucursalId)) ? '—' : 'Sin costo') +
          '</span></div>') +
      (rec > 0
        ? '<div><span>Recargo' + (metodo ? ' · ' + U.esc(metodo.nombre) : '') + '</span>' +
          '<span class="num">' + U.money(rec) + '</span></div>'
        : '') +
      '<div class="total"><span>Total</span><span class="num">' + U.money(totalPedido()) + '</span></div>';
  }

  function revisarMinimo() {
    const aviso = $('#avisoMinimo');
    if (!aviso) return;
    // (71) El mínimo es de la sede, no del barrio. Quien recoge no tiene.
    const minimo = esRecoger() ? 0 : S.pedidoMinimo(borrador.sucursalId);
    const falta = minimo - carrito.subtotal();
    aviso.innerHTML =
      falta > 0
        ? '<div class="caja-datos" style="border-color:var(--rojo)"><b class="rojo">Pedido mínimo a domicilio: ' +
          U.money(minimo) + '</b>' +
          '<p class="mini tenue" style="margin:4px 0 0">Te faltan ' + U.money(falta) + ' en productos (el domicilio no cuenta).</p></div>'
        : '';
  }

  /* --- Paso 3: pago --------------------------------------------- */
  /* ¿Este método es una transferencia? Se pregunta por el GRUPO de caja,
     no por el id: desde que Nequi, Daviplata y Bre-B son métodos aparte,
     comparar con 'transferencia' dejaba fuera a los tres — ni pedían
     comprobante ni enseñaban a qué cuenta pagar. */
  function esTransferencia(metodoId) {
    return S.grupoDeMetodo(metodoId) === 'transferencia';
  }

  /* A qué cuenta transfiere el cliente. Se enseña la del método que
     ELIGIÓ, no las tres: antes había que leer la lista entera para
     encontrar la suya, y era fácil pagar a la que no era. */
  /* (65) La cuenta es la de la SEDE del pedido: cada sede puede recibir
     en la suya. Sin cuenta propia, la de la empresa. */
  function cuentasDe(metodoId, sedeId) {
    const linea = (nombre, valor) =>
      valor ? '<div class="linea"><span class="tenue">' + U.esc(nombre) + '</span><b>' +
              U.esc(valor) + '</b></div>' : '';
    const nombres = { nequi: 'Nequi', daviplata: 'Daviplata', breb: 'Llave Bre-B', transferencia: 'Bancolombia' };
    const cuenta = (id) => S.cuentaDeSede(sedeId, id);

    const elegida = metodoId !== 'transferencia' && nombres[metodoId] ? cuenta(metodoId) : null;
    if (elegida && elegida.numero)
      return linea(nombres[metodoId], elegida.numero) + linea('Titular', elegida.titular);

    /* El genérico —o uno cuya cuenta no esté configurada— enseña todas
       las que haya: más vale de más que dejar al cliente sin a dónde
       pagar. */
    return Object.keys(nombres).map((id) => linea(nombres[id], cuenta(id).numero)).join('') +
           linea('Titular', cuenta(metodoId).titular);
  }

  function pintarPasoPago() {
    const cfg = S.getConfig();
    const P = cfg.pago;

    // Sólo los métodos que administración dejó activos EN ESTA SEDE (65)
    const metodos = S.metodosDeSede(borrador.sucursalId);
    if (!metodos.some((m) => m.id === borrador.metodoPago)) {
      borrador.metodoPago = metodos.length ? metodos[0].id : 'efectivo';
    }

    $('#carritoItems').innerHTML =
      barraPasos(1) +
      '<div class="opciones-pago">' +
      metodos
        .map(
          (m) =>
            '<label class="op"><input type="radio" name="mp" value="' + m.id + '"' +
            (borrador.metodoPago === m.id ? ' checked' : '') + '>' +
            '<div><b>' + U.esc(m.nombre) + '</b>' +
            '<span>' + U.esc(m.descripcion || '') + '</span></div></label>'
        )
        .join('') +
      '</div>' +

      '<div id="detallePago" class="mt-16"></div>';

    $('#carritoPie').innerHTML =
      '<div class="totales" id="totalesPago"></div>' +
      '<button class="btn btn--rojo btn--bloque" id="btnConfirmarPedido">' +
      (S.emblema() ? S.emblema() + ' ' : '') + 'Confirmar pedido</button>' +
      '<button class="btn btn--fantasma btn--bloque mt-8" data-accion="volver-datos">← Volver a mis datos</button>';

    /* Sin `data-accion`: el candado va directo sobre este botón, que se
       vuelve a crear cada vez que se pinta este paso. */
    U.unaVez($('#btnConfirmarPedido'), '⏳ Enviando tu pedido…', confirmarPedido);

    function pintarDetalle() {
      const d = $('#detallePago');
      if (esTransferencia(borrador.metodoPago)) {
        d.innerHTML =
          '<div class="caja-datos">' +
          cuentasDe(borrador.metodoPago, borrador.sucursalId) +
          '</div>' +
          '<label class="campo"><span>Número de referencia o comprobante</span>' +
          '<input class="input" id="fReferencia" placeholder="Últimos 6 dígitos del comprobante" value="' + U.esc(borrador.referencia) + '"></label>' +

          '<div class="campo"><span>Adjuntar comprobante</span>' +
          '<label class="adjunto" id="zonaAdjunto">' +
          '<input type="file" id="fComprobante" accept="image/jpeg,image/png,image/webp" class="oculto">' +
          '<div id="adjuntoContenido">' +
          '<i>📎</i><b>Toca para adjuntar</b>' +
          '<span>Foto o captura del pago · JPG, PNG o WEBP</span>' +
          '</div></label></div>' +

          '<p class="mini tenue">¿Prefieres enviarlo por WhatsApp? Déjalo en blanco y confirma tu pedido: ' +
          'enseguida te sale el botón. Tu pedido queda como <b>pago por confirmar</b> hasta que lo verifiquemos en caja.</p>';

        $('#fReferencia').addEventListener('input', function () {
          borrador.referencia = this.value.trim();
        });
        conectarAdjunto();
      } else if (borrador.metodoPago === 'efectivo') {
        /* Decirlo aquí es lo que hace que el domiciliario salga con las
           vueltas contadas. A domicilio es OBLIGATORIO (migración 53: la
           base tampoco lo deja pasar); para recoger sigue opcional, porque
           se paga en el mostrador. */
        const aDomicilio = !esRecoger();
        d.innerHTML =
          '<label class="campo"><span>¿Con cuánto vas a pagar?' + (aDomicilio ? ' <i class="req">*</i>' : '') + '</span>' +
          '<input class="input" id="fPagaCon" inputmode="numeric" autocomplete="off" ' +
          'placeholder="Ej. 100000 (para llevar tus vueltas)" value="' + U.esc(borrador.pagaCon) + '">' +
          '<small class="mini tenue">' + (aDomicilio
            ? 'Obligatorio para pagar en efectivo: así el domiciliario sale con tus vueltas listas.'
            : 'Opcional. Así te tenemos las vueltas listas.') + '</small>' +
          '<div class="mini" id="avisoPagaCon"></div></label>';

        /* Cuánto va a devolver, o que no alcanza. El cliente lo ve ANTES
           de confirmar, que es cuando todavía puede corregirlo; si no, se
           entera en la puerta y con el domiciliario delante. */
        function avisarPagaCon() {
          const caja = $('#avisoPagaCon');
          if (!caja) return;
          const dado = borrador.pagaCon === '' ? null : Number(borrador.pagaCon);
          const tot = totalPedido();
          if (dado === null) {
            caja.innerHTML = '';
          } else if (dado < tot) {
            caja.innerHTML =
              '<span class="ambar">Con ' + U.money(dado) + ' no alcanza: el total es ' +
              U.money(tot) + '.</span>';
          } else if (dado === tot) {
            caja.innerHTML = '<span class="tenue">Pagas justo, no hay vueltas.</span>';
          } else {
            caja.innerHTML =
              '<span class="tenue">Te devolvemos ' + U.money(dado - tot) + '.</span>';
          }
        }

        $('#fPagaCon').addEventListener('input', function () {
          /* El tope es el de core.pedidos.paga_con: sin él, un dedo
             apoyado en una tecla tumbaba el pedido entero.

             Y el campo se reescribe SIEMPRE con lo que de verdad quedó
             guardado: si no, quien escribe letras las sigue viendo ahí
             mientras el pedido viaja sin ellas, y cree que dijo algo que
             no dijo. */
          borrador.pagaCon = S.montoPagaCon(this.value);
          const limpio = String(borrador.pagaCon);
          if (this.value !== limpio) {
            const alFinal = this.selectionStart === this.value.length;
            this.value = limpio;
            if (alFinal) {
              try {
                this.setSelectionRange(limpio.length, limpio.length);
              } catch (e) {
                /* algunos navegadores no dejan mover el cursor aquí */
              }
            }
          }
          avisarPagaCon();
        });
        avisarPagaCon();
      } else {
        d.innerHTML =
          '<div class="caja-datos"><p class="mini" style="margin:0">El domiciliario llega con datáfono. ' +
          'Ten a mano tu tarjeta; el cobro se hace por el total del pedido.</p></div>';
      }
    }

    $$('input[name="mp"]').forEach((r) =>
      r.addEventListener('change', function () {
        borrador.metodoPago = this.value;
        pintarDetalle();
        /* El total cambia con el método: cada uno puede traer su recargo,
           y el cliente tiene que verlo en el momento de elegir, no al
           final. */
        pintarTotales('#totalesPago');
      })
    );

    pintarDetalle();
    pintarTotales('#totalesPago');
  }

  /* --- Adjuntar el comprobante de la transferencia ----------------
     La imagen se reduce en el navegador antes de guardarla: en el MVP
     todo vive en localStorage, que es pequeño. Si no cabe, se avisa
     con un mensaje claro en vez de fallar en silencio. */
  function conectarAdjunto() {
    const input = $('#fComprobante');
    if (!input) return;

    pintarEstadoAdjunto();

    input.addEventListener('change', function () {
      const archivo = this.files && this.files[0];
      if (!archivo) return;

      $('#adjuntoContenido').innerHTML = '<i>⏳</i><b>Procesando…</b><span>Un momento</span>';

      U.comprimirImagen(archivo, { ladoMaximoPx: 1400 }) // que se lean los números
        .then(function (res) {
          borrador.comprobante = {
            dataUrl: res.dataUrl,
            nombreArchivo: archivo.name,
            pesoKB: res.pesoKB,
          };
          pintarEstadoAdjunto();
          U.toast('Comprobante adjuntado (' + res.pesoKB + ' KB).');
        })
        .catch(function (err) {
          borrador.comprobante = null;
          input.value = '';
          pintarEstadoAdjunto();
          U.toast(err.message, 'error');
        });
    });
  }

  function pintarEstadoAdjunto() {
    const zona = $('#zonaAdjunto');
    const cont = $('#adjuntoContenido');
    if (!zona || !cont) return;

    if (borrador.comprobante) {
      zona.classList.add('adjunto--cargado');
      cont.innerHTML =
        '<img class="adjunto__vista" src="' + borrador.comprobante.dataUrl + '" alt="Comprobante">' +
        '<b>✓ Comprobante listo</b>' +
        '<span>' + U.esc(borrador.comprobante.nombreArchivo) + ' · ' +
        borrador.comprobante.pesoKB + ' KB — toca para cambiarlo</span>';
    } else {
      zona.classList.remove('adjunto--cargado');
      cont.innerHTML =
        '<i>📎</i><b>Toca para adjuntar</b>' +
        '<span>Foto o captura del pago · JPG, PNG o WEBP</span>';
    }
  }

  /* Al ir a WhatsApp el celular puede recargar esta página al volver. El
     pedido recién enviado se guarda en la pestaña para volver a mostrarlo,
     hasta que el cliente lo cierre o pase media hora. */
  const CLAVE_LISTO = 'nascar.listo.' + empresaPortal;

  function guardarListo() {
    try {
      sessionStorage.setItem(CLAVE_LISTO, JSON.stringify({ ts: Date.now(), pedido: ultimoPedido, aviso: avisoPago }));
    } catch (e) { /* sin almacenamiento: sólo no se restaura */ }
  }

  function olvidarListo() {
    try { sessionStorage.removeItem(CLAVE_LISTO); } catch (e) { /* nada */ }
  }

  function restaurarListo() {
    let g = null;
    try { g = JSON.parse(sessionStorage.getItem(CLAVE_LISTO) || 'null'); } catch (e) { /* nada */ }
    if (!g || !g.pedido || !g.pedido.codigo) return;
    if (Date.now() - g.ts > 30 * 60 * 1000) return olvidarListo();
    if (sedeFija && Number(g.pedido.sucursalId) !== Number(sedeFija)) return;
    ultimoPedido = g.pedido;
    avisoPago = g.aviso || '';
    paso = 'listo';
    pintarCarrito();
    abrirCarrito();
  }

  /* --- Paso 4: confirmación ------------------------------------- */
  function pintarPasoListo() {
    const p = ultimoPedido;
    const suc = U.sucursal(p.sucursalId);
    const wa = enlaceWhatsApp(p, suc);

    $('#carritoItems').innerHTML =
      '<div class="ticket">' +
      '<div class="ticket__ok">✓</div>' +
      '<p class="tenue mini" style="margin:0">Tu código de pedido</p>' +
      '<div class="ticket__codigo">' + U.esc(p.codigo) + '</div>' +
      '<p class="tenue mini">Guárdalo para consultar el estado.</p>' +
      '</div>' +

      '<div class="caja-datos">' +
      '<div class="linea"><span class="tenue">Local</span><b>' + U.esc(suc.nombre) + '</b></div>' +
      /* Un pedido para recoger no tiene dirección de entrega: la línea
         salía vacía. Y el tiempo que le importa no es el del domicilio
         sino el de que esté listo. */
      (p.tipo === 'recoger'
        ? '<div class="linea"><span class="tenue">Recoges en</span><b>' +
          U.esc(suc.direccion || suc.nombre) + '</b></div>' +
          '<div class="linea"><span class="tenue">Listo en</span><b>' +
          NASCAR.CONFIG.tiempos.mesa + '</b></div>'
        : '<div class="linea"><span class="tenue">Entrega en</span><b>' +
          U.esc(p.cliente.direccion) + '</b></div>' +
          '<div class="linea"><span class="tenue">Tiempo estimado</span><b>' +
          NASCAR.CONFIG.tiempos.domicilio + '</b></div>') +
      '<div class="linea"><span class="tenue">Total</span><b>' + U.money(p.total) + '</b></div>' +
      '<div class="linea"><span class="tenue">Pago</span><b>' + etiquetaPago(p.metodoPago) + '</b></div>' +
      '</div>' +

      (esTransferencia(p.metodoPago)
        ? '<div class="caja-datos" style="border-color:var(--' + (avisoPago ? 'rojo' : 'ambar') + ')">' +
          (avisoPago
            ? '<b class="rojo">No quedó registrada tu referencia</b>' +
              '<p class="mini tenue" style="margin:4px 0 0">' + U.esc(avisoPago) + '<br>' +
              'Tu pedido <b>' + U.esc(p.codigo) + '</b> sí entró. Manda el soporte por WhatsApp y en caja lo confirman.</p>'
            : '<b class="ambar">Pago por confirmar</b>' +
              '<p class="mini tenue" style="margin:4px 0 0">Tu pedido se despacha apenas verifiquemos la transferencia en caja. ' +
              'Enviar el soporte por WhatsApp acelera el proceso.</p>') +
          '</div>'
        : '') +

      (wa ? '<p class="mini tenue centro mt-8">Se abre WhatsApp con el resumen escrito. Tú decides cuándo enviarlo.</p>' : '');
    $('#carritoItems').scrollTop = 0;

    // En el pie, a la vista: dentro de la lista quedaba escondido en el celular
    $('#carritoPie').innerHTML =
      U.botonWhatsApp(wa, esTransferencia(p.metodoPago) ? 'Enviar soporte por WhatsApp' : 'Enviar pedido por WhatsApp') +
      '<button class="btn btn--fantasma btn--bloque mt-8" data-accion="ver-estado" data-codigo="' + U.esc(p.codigo) + '">Ver estado del pedido</button>' +
      '<button class="btn btn--rojo btn--bloque mt-8" data-accion="cerrar-carrito">Listo</button>';
  }

  function etiquetaPago(m) {
    /* El nombre que la empresa le puso al método. La lista de abajo es
       sólo el respaldo de los tres de siempre: desde que hay Nequi,
       Daviplata y Bre-B, lo que no esté en ella salía como su id en
       crudo —«nequi»— en el mensaje de WhatsApp del cliente. */
    return S.nombreDeMetodo(m);
  }

  /* El mensaje del pedido, uno solo para las dos pantallas: la de
     «pedido enviado» y la del seguimiento. Antes la segunda mandaba una
     frase suelta con el código y el total, y quien atiende tenía que ir a
     buscar el resto.

     `intro` es la línea de arriba cuando el mensaje va con un propósito
     —mandar el soporte del pago, por ejemplo—; sin ella empieza por el
     pedido.

     Aguanta que falten los datos del cliente: consultando el pedido desde
     OTRO aparato, rest.seguimiento no los devuelve a propósito (son suyos
     y no viajan sin sesión). Lo que no se sabe no se escribe, en vez de
     mandar un «Cliente: undefined». */
  function enlaceWhatsApp(p, suc, intro) {
    const recoge = p.tipo === 'recoger';
    const c = p.cliente || {};
    const items = p.items || [];
    const lineas = [
      ...(intro ? [intro, ''] : []),
      // La marca es la de la empresa que atiende, no una escrita a mano
      '*Pedido ' + p.codigo + '* — ' + (S.getConfig().marca || '') + ' ' + suc.corto,
      '',
      ...(c.nombre ? ['Cliente: ' + c.nombre] : []),
      ...(c.telefono ? ['Tel: ' + c.telefono] : []),
      ...(recoge
        ? ['RECOGE EN EL LOCAL: ' + (suc.direccion || suc.nombre)]
        : c.direccion
        ? ['Dirección: ' + c.direccion + (c.zona ? ' (' + c.zona + ')' : '')]
        : []),
      '',
      ...items.map((it) => '• ' + it.cantidad + ' x ' + it.nombre + (it.detalle ? ' (' + it.detalle + ')' : '') + ' — ' + U.money(it.precio * it.cantidad)),
      ...(items.length ? [''] : []),
      'Subtotal: ' + U.money(p.subtotal),
      // Sin domicilio que cobrar no hay línea de domicilio
      ...(recoge ? [] : ['Domicilio: ' + U.money(p.domicilio)]),
      // Sólo si lo hay: una línea en cero no dice nada
      ...(p.recargo ? ['Recargo: ' + U.money(p.recargo)] : []),
      '*Total: ' + U.money(p.total) + '*',
      'Pago: ' + etiquetaPago(p.metodoPago),
    ];
    /* Donde no se escribió nada quedan dos renglones en blanco seguidos:
       se dejan en uno, que es lo que separa los bloques. */
    const limpias = lineas.filter((l, k) => l !== '' || lineas[k - 1] !== '');
    // El número sale de la configuración, nunca del código.
    return U.enlaceWhatsApp(p.sucursalId, limpias.join('\n'));
  }

  /* =================================================================
     VALIDACIÓN Y CREACIÓN DEL PEDIDO
     ================================================================= */
  function validarDatos() {
    leerFormularioDatos();
    const errores = [];
    if (sinEntrega(U.sucursal(borrador.sucursalId)))
      errores.push(U.sucursal(borrador.sucursalId).nombre + ' no está recibiendo domicilios en este momento.');
    if (borrador.nombre.length < 3) errores.push('Escribe tu nombre completo.');
    if (!/^\d{7,10}$/.test(borrador.telefono.replace(/\D/g, '')))
      errores.push('El celular debe tener entre 7 y 10 dígitos.');
    /* Zona, dirección y pedido mínimo son del domicilio. A quien recoge no
       se le puede exigir una dirección que no va a usar nadie, ni un
       mínimo que existe para que salga a cuenta mandar la moto. */
    if (!esRecoger()) {
      if (!borrador.zona && hayZonas(U.sucursal(borrador.sucursalId)))
        errores.push('Elige tu barrio de entrega.');
      if (borrador.direccion.length < 8) errores.push('Escribe la dirección completa.');

      const minimo = S.pedidoMinimo(borrador.sucursalId);
      if (carrito.subtotal() < minimo)
        errores.push('El pedido mínimo a domicilio es ' + U.money(minimo) + ': te faltan ' +
          U.money(minimo - carrito.subtotal()) + '.');
    }

    if (errores.length) {
      U.toast(errores[0], 'error');
      return false;
    }
    return true;
  }

  function confirmarPedido() {
    if (!carrito.items().length) {
      U.toast('Tu pedido está vacío.', 'error');
      return false;
    }

    /* La clave es de este INTENTO de pedido, y vive con el borrador: si el
       envío falla y el cliente vuelve a confirmar, va la misma y la base no
       crea una segunda factura. Se suelta sólo cuando el pedido entra. */
    /* Efectivo a domicilio: hay que decir con cuánto se paga, y que
       alcance. Se revisa aquí, antes de crear nada, y se lleva al campo. */
    if (borrador.metodoPago === 'efectivo' && !esRecoger()) {
      const dado = borrador.pagaCon === '' || borrador.pagaCon == null ? 0 : Number(borrador.pagaCon);
      const tot = totalPedido();
      const msg = !dado
        ? 'Indica con cuánto vas a pagar en efectivo, para que el domiciliario lleve tus vueltas.'
        : dado < tot ? 'Con ' + U.money(dado) + ' no alcanza: el total es ' + U.money(tot) + '.' : '';
      if (msg) {
        U.toast(msg, 'error');
        const campo = $('#fPagaCon');
        if (campo) campo.focus();
        return false;
      }
    }

    if (!borrador.clave) borrador.clave = U.claveEnvio();

    let pedido;
    try {
      pedido = S.crearPedido({
        clave: borrador.clave,
        tipo: esRecoger() ? 'recoger' : 'domicilio',
        sucursalId: borrador.sucursalId,
        cliente: {
          nombre: borrador.nombre,
          telefono: borrador.telefono,
          /* En un pedido para recoger no van ni dirección ni zona, aunque
             el borrador las traiga de antes de cambiar de opción: con zona
             la base le cobraría el domicilio. */
          direccion: esRecoger() ? '' : borrador.direccion,
          zona: esRecoger() ? '' : borrador.zona,
          notas: borrador.notas,
          pagaCon: borrador.pagaCon || '',
        },
        items: carrito.items(),
        metodoPago: borrador.metodoPago,
        costoDomicilio: costoDomicilio(),
      });
    } catch (e) {
      U.toast(e.message || 'No se pudo crear el pedido.', 'error');
      return false; // el botón vuelve: se puede reintentar con la misma clave
    }

    /* AQUÍ EL PEDIDO YA EXISTE.
       --------------------------------------------------------------
       Lo que viene -guardar el comprobante y reportar el pago- puede
       fallar por su cuenta, y si falla NO es un pedido fallido: es un
       pedido con el pago sin reportar.

       Estaba fuera de cualquier try, y la clave del envío se soltaba
       justo antes. O sea: el pedido entraba, reportar el pago reventaba,
       el cliente veía un error, volvía a darle a confirmar... y como ya
       no había clave se generaba otra y entraba OTRO pedido. Tres clics,
       tres pedidos.

       Ahora el fallo del pago se recoge aparte y la clave se suelta al
       final del todo: mientras siga puesta, reintentar devuelve ESTE
       mismo pedido en vez de crear uno nuevo. */
    avisoPago = '';
    if (esTransferencia(borrador.metodoPago)) {
      try {
        if (borrador.comprobante) {
          S.guardarComprobante(pedido.id, borrador.comprobante);
        }
        if (borrador.referencia || borrador.comprobante) {
          S.reportarPago(pedido.id, borrador.referencia || 'con comprobante adjunto');
        }
        pedido = S.getPedido(pedido.id) || pedido;
      } catch (e) {
        avisoPago = e.message || 'No pudimos registrar tu pago.';
      }
    }

    /* De aquí no se vuelve: el pedido entró y se le va a enseñar. */
    borrador.clave = '';

    ultimoPedido = pedido;
    recordarPedido(pedido.codigo); // para seguirlo aunque recargue la página
    paso = 'listo';
    /* Ya: si el cliente se va a WhatsApp sin tocar «Listo» y vuelve, no puede
       encontrar el carrito lleno y pedir dos veces. «listo» pinta ultimoPedido. */
    carrito.vaciar();
    guardarListo();
    pintarCarrito();
    U.toast('¡Pedido ' + pedido.codigo + ' enviado a cocina!');
    /* El pedido entró igual; lo que no entró es el reporte del pago. Se
       dice después, para que la primera noticia sea la buena. */
    if (avisoPago) U.toast('No pudimos registrar tu pago: ' + avisoPago, 'error');
  }

  /* =================================================================
     SEGUIMIENTO DE PEDIDO
     ================================================================= */

  /* ---- Lo que este navegador recuerda ------------------------------
     Del seguimiento se guardan SÓLO los códigos que el cliente ya consultó.
     No son datos del servidor -el estado del pedido se le pregunta siempre a
     la base-: es su propia navegación, como el carrito, y sirve para que al
     recargar la página no tenga que volver a escribir el número.

     Por empresa, porque el mismo teléfono puede pedir en varios negocios.
     Caducan a las 24 horas y no se guardan más de cinco: un código viejo no
     le sirve a nadie y la lista no tiene por qué crecer sola.

     En modo privado el navegador puede negarse a guardar. No pasa nada: todo
     sigue funcionando, simplemente no recuerda. */
  const CLAVE_SEGUIDOS = 'nascar.seguidos.v1';
  const SEGUIDOS_MAX = 5;
  const SEGUIDOS_HORAS = 24;

  function llaveEmpresa() {
    const e = S.getEmpresaActual && S.getEmpresaActual();
    return (e && e.id) || (NASCAR.BACKEND && NASCAR.BACKEND.empresa) || 'local';
  }

  function guardados() {
    try {
      return JSON.parse(localStorage.getItem(CLAVE_SEGUIDOS) || '{}') || {};
    } catch (e) {
      return {};
    }
  }

  function pedidosRecordados() {
    const limite = Date.now() - SEGUIDOS_HORAS * 3600 * 1000;
    const mios = guardados()[llaveEmpresa()];
    return (Array.isArray(mios) ? mios : []).filter((x) => x && x.codigo && x.ts > limite);
  }

  function recordarPedido(codigo) {
    const c = String(codigo || '').trim().toUpperCase();
    if (!c) return;
    const lista = pedidosRecordados().filter((x) => x.codigo !== c);
    lista.push({ codigo: c, ts: Date.now() });
    const todo = guardados();
    todo[llaveEmpresa()] = lista.slice(-SEGUIDOS_MAX);
    try {
      localStorage.setItem(CLAVE_SEGUIDOS, JSON.stringify(todo));
    } catch (e) {
      /* sin permiso para guardar: se sigue, sólo que sin recordar */
    }
  }

  function ultimoRecordado() {
    const lista = pedidosRecordados();
    return lista.length ? lista[lista.length - 1].codigo : '';
  }

  function abrirSeguimiento(codigoInicial) {
    // Sin código a la vista, el último que siguió este navegador
    const inicial = codigoInicial || ultimoRecordado();
    const m = U.modal({
      titulo: 'Seguir mi pedido',
      ancho: 500,
      contenido:
        '<form class="seg-buscar" id="sForm">' +
        '<label class="campo"><span>Número del pedido</span>' +
        /* Texto y no numérico: una sede con numeración propia factura con
           prefijo (S2-00027), y el teclado de números no deja escribirlo. */
        '<input class="input" id="sCodigo" inputmode="text" autocapitalize="characters" autocomplete="off" placeholder="Ej. 00027 o S2-00027" value="' +
        U.esc(inicial) + '" style="text-transform:uppercase"></label>' +
        '<button class="btn btn--azul" id="sBuscar" type="submit">Consultar</button>' +
        '</form>' +
        '<div id="sResultado" class="mt-16" aria-live="polite"></div>',
    });

    let consultado = ''; // lo último que se buscó, para refrescar solo
    let seguido = '';    // su id, para releerlo sin volver a preguntar por código

    /* El pedido que se está mostrando.

         · Cuando el cliente pulsa Consultar se le pregunta a la base por el
           código.
         · De ahí en adelante se lee de la memoria, que js/remoto.js mantiene
           al día cada pocos segundos.

       La diferencia importa: la consulta por código es SÍNCRONA, así que
       hacerla en cada repintado congelaría la pantalla cada vez que el local
       mueve el pedido —y costaría una petición de más, porque el refresco de
       fondo ya trajo ese mismo dato—. */
    function pedidoMostrado(preguntar) {
      if (preguntar || !seguido) {
        const p = S.getPedidoPorCodigo(consultado);
        seguido = p ? p.id : '';
        // Encontrado: este navegador lo recuerda para la próxima visita
        if (p) recordarPedido(p.codigo);
        return p;
      }
      return S.getPedido(seguido) || S.getPedidoPorCodigo(consultado);
    }

    /* Cada paso con su icono y un texto corto que cabe en el celular.
       «En camino» sólo existe para los domicilios: una mesa pasa de listo
       a entregado. Un estado sin texto aquí se muestra con su nombre. */
    function pasosDe(p) {
      const dom = p.tipo === 'domicilio';
      const rec = p.tipo === 'recoger';
      const info = {
        nuevo: { ico: '🧾', corto: 'Recibido', titulo: 'Recibimos tu pedido', texto: 'Ya está en el sistema. En un momento la cocina empieza a prepararlo.' },
        preparacion: { ico: '👨‍🍳', corto: 'Preparando', titulo: 'Estamos preparando tu pedido', texto: 'La cocina está trabajando en él.' },
        listo: dom
          ? { ico: '🛍️', corto: 'Listo', titulo: 'Tu pedido está listo', texto: 'Lo estamos empacando para despacharlo.' }
          : rec
          ? { ico: '🥡', corto: 'Listo', titulo: 'Tu pedido está listo', texto: 'Ya puedes pasar por el local a recogerlo.' }
          : { ico: '🍽️', corto: 'Listo', titulo: 'Tu pedido está listo', texto: 'En un momento lo llevamos a tu mesa.' },
        camino: { ico: '🛵', corto: 'En camino', titulo: 'Tu pedido va en camino', texto: 'El domiciliario va hacia tu dirección. Ten tu teléfono a la mano.' },
        entregado: { ico: '✅', corto: 'Entregado', titulo: '¡Pedido entregado!', texto: 'Gracias por pedir con nosotros. ¡Buen provecho!' },
      };
      /* Sede con comanda impresa: el pedido entra directo a la cocina, así
         que «Recibido» y «Preparando» son un solo paso para el cliente. */
      const conComanda = (U.sucursal(p.sucursalId) || {}).comandaImpresa;
      if (conComanda) {
        info.preparacion = { ico: '👨‍🍳', corto: 'Recibido', titulo: 'Pedido recibido · en preparación',
                             texto: 'Tu pedido ya está en la cocina.' };
      }
      return S.ESTADOS.filter((e) => (e !== 'camino' || dom) && !(conComanda && e === 'nuevo')).map(
        (e) => Object.assign({ id: e }, info[e] || { ico: '•', corto: e, titulo: e, texto: '' })
      );
    }

    function hora(ts) {
      const d = new Date(ts);
      return isNaN(d) ? '' : d.toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });
    }

    /* Pintar mientras ya se está pintando no sirve de nada: preguntar por el
       código deja el pedido en la memoria del Store, el Store avisa del
       cambio y ese aviso vuelve aquí dentro de la propia consulta. Sin este
       candado cada apertura de la pantalla disparaba decenas de peticiones
       —y todas devolvían lo mismo—. */
    let pintando = false;

    function pintar(preguntar) {
      const cont = U.$('#sResultado', m.raiz);
      if (!cont || !consultado || pintando) return;
      pintando = true;
      try {
        dibujar(cont, preguntar);
      } finally {
        pintando = false;
      }
    }

    function dibujar(cont, preguntar) {
      const p = pedidoMostrado(preguntar);

      if (!p) {
        cont.innerHTML =
          '<div class="seg-vacio"><div class="seg-vacio__ico">🔎</div>' +
          '<b>No encontramos el pedido ' + U.esc(consultado.toUpperCase()) + '</b>' +
          '<p>Revisa el número. Los pedidos se consultan desde el mismo celular o computador donde se hicieron.</p></div>';
        return;
      }

      const suc = U.sucursal(p.sucursalId);
      const ultimo = (p.historial || []).slice(-1)[0];
      const datos =
        '<div class="seg-datos">' +
        '<div><span>Pedido</span><b>#' + U.esc(p.codigo) + '</b></div>' +
        '<div><span>Local</span><b>' + U.esc(suc ? suc.nombre : '—') + '</b></div>' +
        /* Decía «Domicilio» para todo lo que no fuera mesa, así que un
           pedido para recoger salía como si fuera a ir en moto. */
        '<div><span>' + (p.tipo === 'mesa' ? 'Mesa' : 'Entrega') + '</span><b>' +
        (p.tipo === 'mesa' ? U.esc(p.mesa) : U.etiquetaTipo(p)) + '</b></div>' +
        '<div><span>Total</span><b>' + U.money(p.total) + '</b></div>' +
        '<div class="seg-datos__ancho"><span>Pago</span><b>' + insigniaPago(p) + '</b></div>' +
        '</div>';

      if (p.estado === 'cancelado' || p.estado === 'anulado') {
        cont.innerHTML =
          '<div class="seg-actual seg-actual--rojo">' +
          '<div class="seg-actual__ico">✖</div><div>' +
          '<span class="seg-actual__kicker">Estado</span>' +
          '<b>Pedido ' + (p.estado === 'anulado' ? 'anulado' : 'cancelado') + '</b>' +
          '<p>' + U.esc(p.motivoCancelacion || 'Si tienes dudas, comunícate con el local.') + '</p>' +
          '</div></div>' + datos;
        return;
      }

      const pasos = pasosDe(p);
      const i = Math.max(0, pasos.findIndex((x) => x.id === p.estado));
      const actual = pasos[i];
      const fin = i === pasos.length - 1;
      const avance = Math.round((i / (pasos.length - 1)) * 100);

      cont.innerHTML =
        '<div class="seg-actual' + (fin ? ' seg-actual--verde' : '') + '">' +
        '<div class="seg-actual__ico' + (fin ? '' : ' seg-actual__ico--vivo') + '">' + actual.ico + '</div><div>' +
        '<span class="seg-actual__kicker">Paso ' + (i + 1) + ' de ' + pasos.length +
        (ultimo ? ' · ' + hora(ultimo.ts) : '') +
        (fin ? '' : '<span class="seg-vivo"><i></i>En vivo</span>') + '</span>' +
        '<b>' + U.esc(actual.titulo) + '</b>' +
        '<p>' + U.esc(actual.texto) + '</p>' +
        '</div></div>' +

        '<div class="seg-pasos" role="list" style="--seg-avance:' + avance + '%">' +
        '<div class="seg-pasos__riel"><i></i></div>' +
        pasos
          .map(function (x, k) {
            const hecho = k < i || (fin && k === i);
            const cls = hecho ? ' is-hecho' : k === i ? ' is-actual' : '';
            return (
              '<div class="seg-paso' + cls + '" role="listitem"' + (k === i ? ' aria-current="step"' : '') + '>' +
              '<span class="seg-paso__punto">' + (hecho ? '✓' : x.ico) + '</span>' +
              '<span class="seg-paso__txt">' + U.esc(x.corto) + '</span>' +
              '</div>'
            );
          })
          .join('') +
        '</div>' +

        (fin ? '' : '<p class="seg-nota">Esta pantalla se actualiza sola: no hace falta volver a consultar.</p>') +
        datos +
        /* Falta confirmar su pago: puede mandar el soporte desde aquí, y
           va el pedido entero —platos, totales y, si este aparato los
           sabe, los datos de entrega—. Quien atiende lo necesita todo
           junto para cuadrar el pago contra la factura. */
        (esTransferencia(p.metodoPago) && p.estadoPago !== 'confirmado' && suc
          ? '<div class="mt-16">' + U.botonWhatsApp(
              enlaceWhatsApp(p, suc, 'Hola, envío el soporte del pago de este pedido:'),
              'Enviar soporte por WhatsApp') + '</div>'
          : '');
    }

    function buscar(e) {
      if (e) e.preventDefault();
      consultado = U.$('#sCodigo', m.raiz).value.trim();
      if (!consultado) {
        U.$('#sCodigo', m.raiz).focus();
        return;
      }
      seguido = '';
      pintar(true);
    }

    U.$('#sForm', m.raiz).addEventListener('submit', buscar);
    // Si el local avanza el pedido, el cliente lo ve sin volver a consultar
    S.onChange(function () {
      if (document.body.contains(m.raiz)) pintar();
    });
    if (inicial) buscar();
  }

  function insigniaPago(p) {
    const map = {
      confirmado: '<span class="verde">Confirmado</span>',
      reportado: '<span class="ambar">Reportado, por confirmar</span>',
      rechazado: '<span class="rojo">Rechazado</span>',
      pendiente: '<span class="tenue">Pendiente</span>',
    };
    return (map[p.estadoPago] || p.estadoPago) + ' · ' + etiquetaPago(p.metodoPago);
  }

  /* =================================================================
     EVENTOS
     ================================================================= */
  function conectarEventos() {
    M.conectar(EVENTOS); // quita el aviso rojo al elegir una opción

    // Acciones globales por data-accion
    U.acciones(EVENTOS, {
      'abrir-carrito': abrirCarrito,
      'cerrar-carrito': cerrarCarrito,
      'seguir': () => abrirSeguimiento(''),
      'ver-estado': (t) => abrirSeguimiento(t.dataset.codigo),
      'vaciar': () =>
        U.confirmar('¿Vaciar todo el pedido?', function () {
          carrito.vaciar();
          U.toast('Pedido vaciado.', 'info');
        }, 'Sí, vaciar'),
      'ir-datos': function () {
        if (!carrito.items().length) return U.toast('Agrega algo primero.', 'error');
        const suc = U.sucursal(sucursalObligatoria() || unidadPortal);
        if (sinEntrega(suc)) return U.toast(suc.nombre + ' no está recibiendo domicilios en este momento.', 'error');
        paso = 'datos';
        pintarCarrito();
      },
      'ir-pago': function () {
        if (!validarDatos()) return;
        paso = 'pago';
        pintarCarrito();
      },
      'volver-carrito': function () {
        paso = 'carrito';
        pintarCarrito();
      },
      'volver-datos': function () {
        paso = 'datos';
        pintarCarrito();
      },
    });

    // Agregar al carrito
    EVENTOS.addEventListener('click', function (e) {
      const d = e.target.closest('[data-add-dia]');
      if (d) return agregarDelDia(d.dataset.addDia, d);

      const ar = e.target.closest('[data-add-armado]');
      if (ar) return agregarArmado(ar);

      const c = e.target.closest('[data-add-carta]');
      if (c) return agregarDeCarta(c.dataset.addCarta);

      const s = e.target.closest('[data-pedir-suc]');
      if (s) {
        return cambiarUnidadPortal(s.dataset.pedirSuc, function () {
          const dia = $('#dia');
          if (dia) dia.scrollIntoView({ behavior: 'smooth' });
        });
      }
    });

    // Controles dentro del carrito
    $('#carrito').addEventListener('click', function (e) {
      const mas = e.target.closest('[data-mas]');
      if (mas) {
        const it = carrito.items()[Number(mas.dataset.mas)];
        if (it && !esRecogerEn(it.sucursalId || unidadPortal) && !U.cabeEnPedido(carrito.items(), it.refId, it.nombre)) return;
        return carrito.cambiarCantidad(Number(mas.dataset.mas), 1);
      }

      const menos = e.target.closest('[data-menos]');
      if (menos) return carrito.cambiarCantidad(Number(menos.dataset.menos), -1);

      const quitar = e.target.closest('[data-quitar]');
      if (quitar) return carrito.quitar(Number(quitar.dataset.quitar));

      const nota = e.target.closest('[data-nota]');
      if (nota) return pedirNota(Number(nota.dataset.nota));
    });

    $('#carritoFondo').addEventListener('click', cerrarCarrito);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('#carrito').classList.contains('is-abierto')) cerrarCarrito();
    });

    // Menú móvil
    $('#burger').addEventListener('click', () => $('#nav').classList.toggle('is-abierto'));
    $$('#nav a').forEach((a) => a.addEventListener('click', () => $('#nav').classList.remove('is-abierto')));

    // El carrito se repinta solo cuando cambia
    carrito.onCambio(function () {
      if (paso === 'carrito' || paso === 'datos') pintarCarrito();
      else pintarCarrito();
    });
  }

  function pedirNota(indice) {
    const it = carrito.items()[indice];
    if (!it) return;
    const m = U.modal({
      titulo: 'Nota para ' + it.nombre,
      ancho: 430,
      contenido:
        '<label class="campo"><span>Indicaciones para la cocina</span>' +
        '<textarea class="textarea" id="nTexto" placeholder="Sin cebolla, término medio, aparte…">' + U.esc(it.notas || '') + '</textarea></label>' +
        '<div class="fila fila--fin"><button class="btn btn--rojo" id="nOk">Guardar nota</button></div>',
    });
    U.$('#nOk', m.raiz).addEventListener('click', function () {
      carrito.fijarNotas(indice, U.$('#nTexto', m.raiz).value.trim());
      m.cerrar();
      U.toast('Nota guardada.');
    });
  }

  /* =================================================================
     ARRANQUE
     ================================================================= */
  function iniciar() {
    S.sembrar();

    $('#fechaHoy').textContent = U.fechaLarga(S.hoy());

    /* En el enlace de una sede, un carrito que traiga productos de otra
       (de una visita anterior) se vacía: este pedido sólo sale de aquí. */
    if (sedeFija) {
      const de = sucursalObligatoria();
      if (de && de !== sedeFija) carrito.vaciar();
      const logo = document.querySelector('a.logo');
      if (logo) logo.setAttribute('href', location.pathname + location.search);
    }

    borrador.sucursalId = unidadPortal || borrador.sucursalId;
    pintarSelectorSucursalDia();
    $('#filtroSucursalDia').addEventListener('change', function () {
      cambiarUnidadPortal(this.value);
    });
    pintarDia();
    pintarFiltros();
    pintarCarta();
    pintarSucursales();
    pintarPie();
    conectarEventos();
    pintarCarrito();
    U.iniciarComunes();
    restaurarListo();
    pedirEleccionDeSede(); // varias sedes sin enlace de sede, o enlace de una sede que no es de aquí

    /* Si el panel cambia algo —carta, precios, sucursales, datos del
       restaurante— la página pública se actualiza sola. */
    S.onChange(function () {
      pintarSelectorSucursalDia();
      pintarDia();
      pintarFiltros();
      pintarCarta();
      pintarSucursales();
      pintarPie();
    });
  }

  document.addEventListener('DOMContentLoaded', iniciar);
})();
