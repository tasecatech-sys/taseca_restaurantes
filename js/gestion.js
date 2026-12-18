/* ==========================================================================
   NASCAR · gestion.js
   Pantallas de administración de la configuración del restaurante:

     🍽 Carta        productos y categorías
     📦 Stock        catálogo de inventario (el mismo que usan los cierres)
     👥 Usuarios     usuarios y roles del MVP
     🏪 Unidades     unidades / locales de la empresa
     ⚙️ Configuración datos del negocio y métodos de pago

   Todo pasa por NASCAR.Store; aquí no se toca localStorage.
   Cada acción comprueba permisos con NASCAR.Auth antes de ejecutarse:
   ocultar un botón no basta.
   ========================================================================== */

window.NASCAR = window.NASCAR || {};

NASCAR.Gestion = (function () {
  'use strict';

  const S = NASCAR.Store;
  const U = NASCAR.UI;
  const A = NASCAR.Auth;

  let ctx = null; // { raiz, sucursalGlobal() }

  function $(sel) {
    return ctx.raiz.querySelector(sel);
  }
  function $$(sel) {
    return Array.prototype.slice.call(ctx.raiz.querySelectorAll(sel));
  }

  /* La unidad en la que se trabaja. Carta, categorías y stock son de
     ella: lo de otra unidad no se lista ni se toca desde aquí. */
  function unidadCtx() {
    return Number(ctx.sucursalGlobal()) || S.unidadActivaId();
  }

  // '2026-11-21' -> '21/11/2026'
  function fechaDdMm(iso) {
    if (!iso) return '—';
    const p = String(iso).slice(0, 10).split('-');
    return p[2] + '/' + p[1] + '/' + p[0];
  }

  /* Ejecuta una escritura y, si falla (por ejemplo, la base de datos la
     rechaza), muestra el motivo. Devuelve si se pudo. */
  function intentar(fn) {
    try {
      fn();
      return true;
    } catch (err) {
      U.toast(err.message || 'No se pudo guardar.', 'error');
      return false;
    }
  }

  function badgeUnidad(idU) {
    const s = U.sucursal(idU);
    return '<span class="badge badge--linea">' + S.getTipoNegocio(s.tipoNegocio).icono + ' ' + U.esc(s.nombre) + '</span>';
  }

  /* =================================================================
     ARRANQUE
     ================================================================= */
  function iniciar(opciones) {
    ctx = {
      raiz: opciones.raiz,
      sucursalGlobal: opciones.sucursalGlobal || (() => ''),
      irATab: opciones.irATab || null,
    };

    conectarSubTabs();
    if ($('[data-panel="carta"]')) conectarCarta();
    if ($('[data-panel="stock"]')) conectarStock();
    if ($('[data-panel="usuarios"]')) conectarUsuarios();
    if ($('[data-panel="config"]')) conectarConfig();

    refrescar();
  }

  function refrescar() {
    if (!ctx) return;
    if ($('#tablaProductos')) pintarProductos();
    if ($('#tablaCategorias')) pintarCategorias();
    if ($('#tablaStock')) pintarStock();
    if ($('#tablaUsuarios')) pintarUsuarios();
    if ($('#formConfig')) pintarConfig();
    if ($('#listaSucursalesAdmin')) pintarSucursalesAdmin();
    if ($('#listaMetodosPago')) pintarMetodosPago();
    if ($('#listaModulos')) pintarModulos();
  }

  /* Sub-pestañas genéricas dentro de un panel */
  function conectarSubTabs() {
    ctx.raiz.addEventListener('click', function (e) {
      const t = e.target.closest('.sub-tab[data-sub]');
      if (!t) return;
      const grupo = t.closest('[data-panel]');
      if (!grupo) return;
      grupo.querySelectorAll('.sub-tab[data-sub]').forEach((x) => x.classList.toggle('is-activo', x === t));
      grupo.querySelectorAll('[data-sub-panel]').forEach((p) =>
        p.classList.toggle('oculto', p.dataset.subPanel !== t.dataset.sub)
      );
    });
  }

  /* =================================================================
     🍽  CARTA · PRODUCTOS
     ================================================================= */
  function conectarCarta() {
    $('#btnNuevoProducto').addEventListener('click', () => editarProducto(null));
    $('#btnNuevaCategoria').addEventListener('click', () => editarCategoria(null));

    ['#fBuscarProducto', '#fCatProducto', '#fEstadoProducto'].forEach(function (s) {
      const el = $(s);
      if (el) {
        el.addEventListener('input', pintarProductos);
        el.addEventListener('change', pintarProductos);
      }
    });

    $('#btnResetCarta').addEventListener('click', function () {
      if (!A.exigir('carta')) return;
      U.confirmar(
        'La carta de ESTA unidad vuelve a como viene de fábrica. Los productos creados ' +
          'en esta unidad se pierden; las demás unidades no se tocan.',
        function () {
          if (!intentar(() => S.resetCarta(null, unidadCtx()))) return;
          U.toast('Carta restaurada.', 'info');
          avisarCambio();
        },
        'Sí, restaurar'
      );
    });

    // Edición rápida en la tabla (precio y disponibilidad)
    $('#tablaProductos').addEventListener('change', function (e) {
      const pr = e.target.closest('[data-precio]');
      if (pr) {
        if (!A.exigir('carta')) return pintarProductos();
        const v = Number(pr.value);
        if (!isFinite(v) || v < 0) {
          U.toast('Precio inválido.', 'error');
          return pintarProductos();
        }
        if (!intentar(() => S.ajustarPlatoCarta(pr.dataset.precio, { precio: v }))) return pintarProductos();
        U.toast('Precio actualizado.');
        return avisarCambio();
      }
    });

    $('#tablaProductos').addEventListener('click', function (e) {
      const ed = e.target.closest('[data-editar-prod]');
      if (ed) return editarProducto(ed.dataset.editarProd);

      const ag = e.target.closest('[data-agotar]');
      if (ag) {
        if (!A.exigir('carta')) return;
        const p = S.getPlatoCarta(ag.dataset.agotar);
        if (!intentar(() => S.ajustarPlatoCarta(p.id, { agotado: !p.agotado }))) return;
        U.toast(p.agotado ? 'Vuelve a estar disponible.' : 'Marcado como agotado.', 'info');
        return avisarCambio();
      }

      const ac = e.target.closest('[data-activar-prod]');
      if (ac) {
        if (!A.exigir('carta')) return;
        const p = S.getPlatoCarta(ac.dataset.activarProd);
        if (!intentar(() => S.ajustarPlatoCarta(p.id, { activo: !p.activo }))) return;
        U.toast(p.activo ? 'Producto ocultado de la carta.' : 'Producto visible de nuevo.', 'info');
        return avisarCambio();
      }

      const bo = e.target.closest('[data-borrar-prod]');
      if (bo) {
        if (!A.exigir('carta')) return;
        const p = S.getPlatoCarta(bo.dataset.borrarProd);
        return U.confirmar(
          '¿Eliminar "' + p.nombre + '" de la carta?',
          function () {
            let res;
            if (!intentar(() => (res = S.borrarPlatoCarta(p.id)))) return;
            U.toast(
              res.eliminado
                ? 'Producto eliminado.'
                : 'El producto ya tiene ventas registradas, así que se ocultó en vez de borrarlo (los pedidos antiguos no se tocan).',
              res.eliminado ? 'ok' : 'info'
            );
            avisarCambio();
          },
          'Sí, eliminar'
        );
      }
    });

    $('#tablaCategorias').addEventListener('click', function (e) {
      const ed = e.target.closest('[data-editar-cat]');
      if (ed) return editarCategoria(ed.dataset.editarCat);

      const ac = e.target.closest('[data-activar-cat]');
      if (ac) {
        if (!A.exigir('carta')) return;
        const c = S.getCategorias({ todas: true }).find((x) => x.id === ac.dataset.activarCat);
        if (!intentar(() => S.guardarCategoria({ id: c.id, activa: c.activa === false }))) return;
        U.toast(c.activa === false ? 'Categoría activada.' : 'Categoría desactivada.', 'info');
        return avisarCambio();
      }

      const bo = e.target.closest('[data-borrar-cat]');
      if (bo) {
        if (!A.exigir('carta')) return;
        const c = S.getCategorias({ todas: true }).find((x) => x.id === bo.dataset.borrarCat);
        return U.confirmar('¿Eliminar la categoría "' + c.nombre + '"?', function () {
          try {
            S.borrarCategoria(c.id);
            U.toast('Categoría eliminada.', 'info');
            avisarCambio();
          } catch (err) {
            U.toast(err.message, 'error');
          }
        }, 'Sí, eliminar');
      }
    });
  }

  function pintarProductos() {
    const q = ($('#fBuscarProducto').value || '').trim().toLowerCase();
    const cat = $('#fCatProducto').value;
    const estado = $('#fEstadoProducto').value;

    const unidad = unidadCtx();

    // Selector de categorías siempre al día (las de ESTA unidad)
    const cats = S.getCategorias({ todas: true, sucursalId: unidad });
    const sel = $('#fCatProducto');
    if (sel.dataset.n !== String(cats.length)) {
      sel.innerHTML =
        '<option value="">Todas las categorías</option>' +
        cats.map((c) => '<option value="' + c.id + '">' + U.esc(c.nombre) + '</option>').join('');
      sel.dataset.n = String(cats.length);
      sel.value = cat;
    }

    const cartaUnidad = S.getCarta({ todas: true, sucursalId: unidad });
    let lista = cartaUnidad.slice();
    if (cat) lista = lista.filter((p) => p.cat === cat);
    if (q) lista = lista.filter((p) => p.nombre.toLowerCase().includes(q) || (p.codigo || '').toLowerCase().includes(q));
    if (estado === 'activos') lista = lista.filter((p) => p.activo);
    if (estado === 'inactivos') lista = lista.filter((p) => !p.activo);
    if (estado === 'agotados') lista = lista.filter((p) => p.agotado);

    const nombreCat = {};
    cats.forEach((c) => (nombreCat[c.id] = c.nombre));
    const sucursales = S.getSucursales({ todas: true });

    $('#kpisCarta').innerHTML =
      kpi('Productos en carta', cartaUnidad.length, 'De ' + U.sucursal(unidad).nombre) +
      kpi('Visibles al público', S.getCartaDisponible(unidad).length, 'Activos y con existencias', 'verde') +
      kpi('Agotados', cartaUnidad.filter((p) => p.agotado).length, 'No se pueden pedir', 'ambar') +
      kpi('Ocultos', cartaUnidad.filter((p) => !p.activo).length,
          (function () {
            const n = cartaUnidad.filter((p) => p.activo && p.soloPersonal).length;
            return n ? 'Y ' + n + ' solo para el personal' : 'No aparecen en la carta';
          })());

    if (!lista.length) {
      $('#tablaProductos').innerHTML =
        '<tr><td colspan="7"><div class="vacio" style="border:0">Sin resultados.</div></td></tr>';
      return;
    }

    $('#tablaProductos').innerHTML = lista
      .map(function (p) {
        const sucTexto = !p.sucursales.length
          ? '<span class="mini ambar">Sin unidad</span>'
          : p.sucursales
              .map(function (idS) {
                const s = sucursales.find((x) => Number(x.id) === Number(idS));
                return '<span class="badge badge--linea">' + U.esc(s ? s.corto : idS) + '</span>';
              })
              .join(' ');

        return (
          '<tr' + (!p.activo ? ' style="opacity:.55"' : '') + '>' +
          '<td><b>' + U.esc(p.nombre) + '</b>' +
          '<br><span class="mini tenue mono">' + U.esc(p.codigo) + '</span>' +
          (p.desc ? '<br><span class="mini tenue">' + U.esc(p.desc) + '</span>' : '') + '</td>' +

          '<td><span class="badge badge--linea">' + U.esc(nombreCat[p.cat] || p.cat) + '</span></td>' +

          '<td class="derecha nowrap">' +
          '<input class="input num derecha" type="number" min="0" step="500" data-precio="' + p.id + '" ' +
          'value="' + p.precio + '" style="width:118px;padding:7px 10px">' +
          (p.modificado ? '<br><span class="mini tenue">antes ' + U.money(p.precioBase) + '</span>' : '') +
          '</td>' +

          '<td class="col-num">' + p.orden + '</td>' +
          '<td>' + sucTexto + '</td>' +

          '<td>' +
          (!p.activo
            ? '<span class="badge badge--gris">Oculto</span>'
            : p.agotado
            ? '<span class="badge badge--ambar">Agotado</span>'
            : '<span class="badge badge--verde">Disponible</span>') +
          (p.activo && p.soloPersonal
            ? ' <span class="badge badge--linea" title="Lo venden mesero y caja; el cliente no lo ve">Solo personal</span>'
            : '') +
          '</td>' +

          '<td class="nowrap">' +
          '<button class="btn btn--fantasma btn--xs" data-editar-prod="' + p.id + '">Editar</button> ' +
          '<button class="btn btn--fantasma btn--xs" data-agotar="' + p.id + '">' +
          (p.agotado ? 'Reactivar' : 'Agotar') + '</button> ' +
          '<button class="btn btn--fantasma btn--xs" data-activar-prod="' + p.id + '">' +
          (p.activo ? 'Ocultar' : 'Mostrar') + '</button> ' +
          '<button class="btn btn--fantasma btn--xs" data-borrar-prod="' + p.id + '" ' +
          'style="border-color:var(--rojo);color:var(--rojo-claro)">✕</button>' +
          '</td></tr>'
        );
      })
      .join('');
  }

  /* =================================================================
     LA FOTO DE UN PLATO

     Antes era una casilla para pegar una dirección, que es pedirle a
     quien monta la carta que suba la imagen a algún sitio por su cuenta.
     Nadie lo hace, y por eso ninguna carta tenía fotos.

     Ahora se elige el archivo y se sube a Supabase Storage. La casilla de
     la dirección se queda: sirve para pegar una foto que ya esté en
     internet, y para ver dónde quedó la que se subió.
     ================================================================= */

  /* El nombre del archivo es el CÓDIGO del producto, para que volver a
     subir otra foto reemplace la anterior en vez de dejar basura.

     Un producto que todavía no se ha guardado no tiene código, así que
     se le pone uno provisional; cuando se vuelva a editar, ya con
     código, la siguiente foto irá a su sitio definitivo. */
  function nombreDeFoto(p) {
    const base = String(p.codigo || '').trim() || 'nuevo-' + Date.now().toString(36);
    return base.replace(/[^A-Za-z0-9._-]/g, '-') + '.jpg';
  }

  function bloqueFoto(p) {
    /* Sin base en la nube no hay Storage: queda la casilla de siempre en
       vez de un botón que no haría nada. */
    const sePuedeSubir = typeof S.subirFotoCarta === 'function';

    return (
      '<div class="campo"><span>Foto del plato</span>' +
      '<div class="foto-plato" id="pFotoCaja">' +
      '<div class="foto-plato__vista" id="pFotoVista"></div>' +
      '<div class="foto-plato__acciones">' +
      (sePuedeSubir
        ? '<label class="btn btn--fantasma btn--sm" style="cursor:pointer;margin:0">' +
          '📷 Subir foto' +
          '<input type="file" id="pFotoArchivo" accept="image/*" hidden></label> '
        : '') +
      '<button type="button" class="btn btn--fantasma btn--sm" id="pFotoQuitar">Quitar</button>' +
      '<p class="mini tenue" style="margin:8px 0 0">' +
      (sePuedeSubir
        ? 'Se guarda en la carpeta de tu empresa. Subir otra con el mismo plato reemplaza la anterior.'
        : 'Pega la dirección de una imagen que ya esté publicada.') +
      '</p>' +
      '</div></div>' +
      '<input class="input mt-8" id="pImagen" value="' + U.esc(p.imagen || '') +
      '" placeholder="https://…"></div>'
    );
  }

  /* Conecta el bloque de la foto una vez abierto el cuadro. Todo gira en
     torno a #pImagen: ahí vive el valor que se guarda, lo haya puesto la
     subida o la mano de alguien. */
  function conectarFoto(m, p) {
    const campo = U.$('#pImagen', m.raiz);
    const vista = U.$('#pFotoVista', m.raiz);
    const archivo = U.$('#pFotoArchivo', m.raiz);
    const quitar = U.$('#pFotoQuitar', m.raiz);
    if (!campo || !vista) return;

    function pintar() {
      const src = campo.value.trim();
      vista.innerHTML = src
        ? '<img src="' + U.esc(src) + '" alt="">'
        : '<span class="mini tenue">Sin foto</span>';
      if (quitar) quitar.classList.toggle('oculto', !src);
    }

    campo.addEventListener('input', pintar);

    if (quitar)
      quitar.addEventListener('click', function () {
        /* Sólo se quita de la carta. El archivo se queda en Storage: lo
           puede estar usando otro plato, y borrar de verdad algo que no
           se ve es como se pierden las fotos. */
        campo.value = '';
        pintar();
      });

    if (archivo)
      archivo.addEventListener('change', function () {
        const f = this.files && this.files[0];
        if (!f) return;
        this.value = ''; // para poder reintentar con el mismo archivo

        vista.innerHTML = '<span class="mini tenue">⏳ Subiendo…</span>';

        U.comprimirImagen(f)
          .then((img) => S.subirFotoCarta(img.dataUrl, nombreDeFoto(p)))
          .then(function (url) {
            campo.value = url;
            pintar();
            U.toast('Foto subida.');
          })
          .catch(function (err) {
            pintar();
            U.toast(err.message || 'No se pudo subir la foto.', 'error');
          });
      });

    pintar();
  }

  function editarProducto(platoId) {
    if (!A.exigir('carta')) return;

    const p = platoId
      ? S.getPlatoCarta(platoId)
      : { id: '', codigo: '', nombre: '', desc: '', cat: '', precio: 0, tag: '',
          orden: (S.getCarta({ todas: true, sucursalId: unidadCtx() }).length + 1) * 10,
          activo: true, agotado: false, sucursales: [unidadCtx()], imagen: '' };

    // Las categorías de la(s) unidad(es) del producto
    const cats = S.getCategorias({ todas: true }).filter((c) =>
      (c.sucursales || []).some((x) => p.sucursales.map(Number).indexOf(Number(x)) >= 0)
    );

    const m = U.modal({
      titulo: platoId ? 'Editar producto' : 'Nuevo producto de la carta',
      ancho: 580,
      contenido:
        '<div class="rejilla-2">' +
        '<label class="campo"><span>Nombre <i class="req">*</i></span>' +
        '<input class="input" id="pNombre" value="' + U.esc(p.nombre) + '" placeholder="Ej. Churrasco Pole Position"></label>' +
        '<label class="campo"><span>Código interno</span>' +
        '<input class="input" id="pCodigo" value="' + U.esc(p.codigo) + '" placeholder="Se genera solo si lo dejas vacío"></label>' +
        '</div>' +

        '<label class="campo"><span>Descripción</span>' +
        '<textarea class="textarea" id="pDesc" placeholder="Lo que ve el cliente debajo del nombre">' + U.esc(p.desc) + '</textarea></label>' +

        '<div class="rejilla-2">' +
        '<label class="campo"><span>Categoría <i class="req">*</i></span>' +
        '<select class="select" id="pCat"><option value="">Elegir…</option>' +
        cats.map((c) => '<option value="' + c.id + '"' + (c.id === p.cat ? ' selected' : '') + '>' +
          U.esc(c.nombre) + (c.activa === false ? ' (inactiva)' : '') + '</option>').join('') +
        '</select></label>' +

        '<label class="campo"><span>Precio (COP) <i class="req">*</i></span>' +
        '<input class="input" type="number" min="0" step="500" id="pPrecio" value="' + Number(p.precio) + '"></label>' +

        '<label class="campo"><span>Etiqueta</span>' +
        '<select class="select" id="pTag">' +
        [['', 'Sin etiqueta'], ['popular', '★ El más pedido'], ['nuevo', 'Nuevo'],
         ['picante', '🌶 Picante'], ['compartir', 'Para compartir']]
          .map(([v, t]) => '<option value="' + v + '"' + (v === (p.tag || '') ? ' selected' : '') + '>' + t + '</option>')
          .join('') +
        '</select></label>' +

        '<label class="campo"><span>Orden de aparición</span>' +
        '<input class="input" type="number" min="0" step="10" id="pOrden" value="' + Number(p.orden) + '"></label>' +

        // (71) Sólo si la empresa usa máximos por pedido
        (S.getConfig().maximosActivos
          ? '<label class="campo"><span>Máximo por domicilio</span>' +
            '<input class="input" type="number" min="0" max="99" step="1" id="pMaximo" value="' + (Number(p.maximo) || '') +
            '" placeholder="Sin máximo"></label>'
          : '') +
        '</div>' +

        bloqueFoto(p) +

        '<div class="campo"><span>Unidad</span>' +
        '<div class="fila" style="gap:6px">' + p.sucursales.map(badgeUnidad).join('') + '</div>' +
        '<span class="mini tenue">' +
        (p.sucursales.length > 1
          ? 'Producto anterior a las unidades: lo comparten estas unidades.'
          : 'El producto es de esta unidad y sólo se vende aquí.') +
        '</span></div>' +

        /* Tres estados: en la carta (todos), solo personal (mesero y caja,
           p. ej. una botella de vidrio que no va a domicilio) u oculto. */
        '<label class="campo" style="margin:8px 0 10px"><span>¿Quién lo ve?</span>' +
        '<select class="select" id="pVisibilidad">' +
        [
          ['carta', 'En la carta · clientes, mesero y caja'],
          ['personal', 'Solo personal · mesero y caja (el cliente no lo ve)'],
          ['oculto', 'Oculto · nadie lo vende'],
        ].map(function (o) {
          const actual = !p.activo ? 'oculto' : p.soloPersonal ? 'personal' : 'carta';
          return '<option value="' + o[0] + '"' + (o[0] === actual ? ' selected' : '') + '>' + o[1] + '</option>';
        }).join('') +
        '</select></label>' +
        '<div class="fila" style="gap:18px;margin:0 0 16px">' +
        '<label class="fila mini" style="gap:8px"><input type="checkbox" id="pAgotado"' +
        (p.agotado ? ' checked' : '') + ' style="accent-color:var(--ambar);width:18px;height:18px"> Agotado hoy</label>' +
        '</div>' +

        '<label class="op" style="cursor:pointer;margin-bottom:16px">' +
        '<input type="checkbox" id="pSinCocina"' + (p.requierePreparacion === false ? ' checked' : '') + '>' +
        '<div><b>Se entrega en el acto</b>' +
        '<span>Una gaseosa, un empaquetado, algo de vitrina: en la venta directa se cobra ' +
        'y se entrega sin pasar por cocina. Déjalo sin marcar si hay que prepararlo.</span></div></label>' +

        '<div class="fila fila--fin">' +
        '<button class="btn btn--fantasma" id="pNo">Cancelar</button>' +
        '<button class="btn btn--rojo" id="pSi">Guardar</button></div>',
    });

    conectarFoto(m, p);

    U.$('#pNo', m.raiz).onclick = m.cerrar;
    U.$('#pSi', m.raiz).onclick = function () {
      try {
        S.guardarPlatoCarta({
          maximo: U.$('#pMaximo', m.raiz) ? Number(U.$('#pMaximo', m.raiz).value) || 0 : Number(p.maximo) || 0,
          id: p.id || undefined,
          codigo: U.$('#pCodigo', m.raiz).value.trim(),
          nombre: U.$('#pNombre', m.raiz).value.trim(),
          desc: U.$('#pDesc', m.raiz).value.trim(),
          cat: U.$('#pCat', m.raiz).value,
          precio: U.$('#pPrecio', m.raiz).value,
          tag: U.$('#pTag', m.raiz).value,
          orden: Number(U.$('#pOrden', m.raiz).value) || 0,
          imagen: U.$('#pImagen', m.raiz).value.trim(),
          sucursales: p.sucursales,
          activo: U.$('#pVisibilidad', m.raiz).value !== 'oculto',
          soloPersonal: U.$('#pVisibilidad', m.raiz).value === 'personal',
          agotado: U.$('#pAgotado', m.raiz).checked,
          requierePreparacion: !U.$('#pSinCocina', m.raiz).checked,
        });
      } catch (err) {
        return U.toast(err.message, 'error');
      }

      m.cerrar();
      U.toast(platoId ? 'Producto actualizado.' : 'Producto creado y publicado en la carta.');
      avisarCambio();
    };
  }

  /* =================================================================
     🍽  CARTA · CATEGORÍAS
     ================================================================= */
  function pintarCategorias() {
    const cats = S.getCategorias({ todas: true, sucursalId: unidadCtx() });
    const carta = S.getCarta({ todas: true, sucursalId: unidadCtx() });

    $('#tablaCategorias').innerHTML = cats
      .map(function (c) {
        const n = carta.filter((p) => p.cat === c.id).length;
        return (
          '<tr' + (c.activa === false ? ' style="opacity:.55"' : '') + '>' +
          '<td style="font-size:22px">' + (c.icono || '🍽️') + '</td>' +
          '<td><b>' + U.esc(c.nombre) + '</b><br><span class="mini tenue mono">' + U.esc(c.id) + '</span></td>' +
          '<td class="col-num">' + (c.orden || 0) + '</td>' +
          '<td class="col-num">' + n + '</td>' +
          '<td>' + (c.activa === false
            ? '<span class="badge badge--gris">Inactiva</span>'
            : '<span class="badge badge--verde">Activa</span>') + '</td>' +
          '<td class="nowrap">' +
          '<button class="btn btn--fantasma btn--xs" data-editar-cat="' + c.id + '">Editar</button> ' +
          '<button class="btn btn--fantasma btn--xs" data-activar-cat="' + c.id + '">' +
          (c.activa === false ? 'Activar' : 'Desactivar') + '</button> ' +
          (n === 0
            ? '<button class="btn btn--fantasma btn--xs" data-borrar-cat="' + c.id + '" ' +
              'style="border-color:var(--rojo);color:var(--rojo-claro)">✕</button>'
            : '') +
          '</td></tr>'
        );
      })
      .join('');
  }

  /* Las opciones del desplegable de iconos.

     Si la categoría ya tiene uno que no está en la lista —lo escribió
     alguien cuando esto era una casilla de texto, o se quitó de
     NASCAR.ICONOS_CATEGORIA— se añade arriba en vez de perderse. Abrir
     a editar el nombre no puede cambiarle el icono por la espalda. */
  function opcionesDeIcono(actual) {
    const lista = NASCAR.ICONOS_CATEGORIA || [];
    const elegido = String(actual || '').trim();
    const conocido = lista.some((x) => x.icono === elegido);

    const opcion = (icono, texto, sel) =>
      '<option value="' + U.esc(icono) + '"' + (sel ? ' selected' : '') + '>' +
      U.esc(icono + '  ' + texto) + '</option>';

    return (
      (elegido && !conocido ? opcion(elegido, 'el que tenía', true) : '') +
      lista.map((x) => opcion(x.icono, x.nombre, conocido && x.icono === elegido)).join('')
    );
  }

  function editarCategoria(catId) {
    if (!A.exigir('carta')) return;
    const c = catId
      ? S.getCategorias({ todas: true }).find((x) => x.id === catId)
      : { id: '', nombre: '', icono: '🍽️', activa: true, sucursales: [unidadCtx()],
          orden: (S.getCategorias({ todas: true, sucursalId: unidadCtx() }).length + 1) * 10 };

    const m = U.modal({
      titulo: catId ? 'Editar categoría' : 'Nueva categoría',
      ancho: 460,
      contenido:
        '<div class="rejilla-2">' +
        '<label class="campo"><span>Nombre <i class="req">*</i></span>' +
        '<input class="input" id="cNombre" value="' + U.esc(c.nombre) + '" placeholder="Ej. Parrilla"></label>' +
        '<label class="campo"><span>Icono</span>' +
        '<select class="select" id="cIcono">' + opcionesDeIcono(c.icono) + '</select></label>' +
        '</div>' +
        '<label class="campo"><span>Orden de aparición</span>' +
        '<input class="input" type="number" min="0" step="10" id="cOrden" value="' + Number(c.orden || 0) + '"></label>' +
        '<label class="fila mini" style="gap:8px;margin-bottom:16px">' +
        '<input type="checkbox" id="cActiva"' + (c.activa !== false ? ' checked' : '') +
        ' style="accent-color:var(--verde);width:18px;height:18px"> Se muestra en la carta</label>' +
        '<div class="fila fila--fin">' +
        '<button class="btn btn--fantasma" id="cNo">Cancelar</button>' +
        '<button class="btn btn--rojo" id="cSi">Guardar</button></div>',
    });

    U.$('#cNo', m.raiz).onclick = m.cerrar;
    U.$('#cSi', m.raiz).onclick = function () {
      const nombre = U.$('#cNombre', m.raiz).value.trim();
      if (nombre.length < 2) return U.toast('Escribe el nombre de la categoría.', 'error');

      const ok = intentar(() =>
        S.guardarCategoria({
          id: c.id || undefined,
          nombre: nombre,
          icono: U.$('#cIcono', m.raiz).value.trim() || '🍽️',
          orden: Number(U.$('#cOrden', m.raiz).value) || 0,
          activa: U.$('#cActiva', m.raiz).checked,
          sucursales: c.sucursales && c.sucursales.length ? c.sucursales : [unidadCtx()],
        })
      );
      if (!ok) return;
      m.cerrar();
      U.toast(catId ? 'Categoría actualizada.' : 'Categoría creada.');
      avisarCambio();
    };
  }

  /* =================================================================
     📦  STOCK
     ================================================================= */
  /* Filtro rápido activo en 📦 Stock: '' | normal | bajo | sin | inactivos */
  let filtroStock = '';

  function conectarStock() {
    $('#btnNuevoStock').addEventListener('click', () => editarProductoStock(null));
    const btnGrupos = $('#btnGruposCambio');
    if (btnGrupos) btnGrupos.addEventListener('click', abrirGruposCambio);
    ['#fBuscarStock', '#fAreaStock'].forEach(function (s) {
      const el = $(s);
      el.addEventListener('input', pintarStock);
      el.addEventListener('change', pintarStock);
    });

    $('#chipsStock').addEventListener('click', function (e) {
      const b = e.target.closest('[data-chip-stock]');
      if (!b) return;
      filtroStock = b.dataset.chipStock;
      pintarStock();
    });

    /* 🛒 Productos por pedir: dos accesos rápidos, los dos reutilizando
       lo que ya existe. "Ver producto" abre la ficha del propio módulo
       Stock; "Registrar entrada" lleva a la pestaña Entradas con el
       producto ya elegido — no hay un segundo sistema de compras. */
    $('#porPedirStock').addEventListener('click', function (e) {
      const ver = e.target.closest('[data-ver-producto]');
      if (ver) return editarProductoStock(ver.dataset.verProducto);

      const ent = e.target.closest('[data-pedir-entrada]');
      if (ent) {
        if (!A.exigir('entradas')) return;
        if (NASCAR.Inventario && NASCAR.Inventario.prepararEntrada)
          NASCAR.Inventario.prepararEntrada(ent.dataset.pedirEntrada, ent.dataset.cantidad);
        if (ctx.irATab) ctx.irATab('entradas');
      }
    });

    $('#fAreaStock').innerHTML =
      '<option value="">Comidas y bar</option>' +
      NASCAR.AREAS.map((a) => '<option value="' + a.id + '">' + a.icono + ' ' + a.nombre + '</option>').join('');

    $('#btnResetStock').addEventListener('click', function () {
      if (!A.exigir('stock')) return;
      U.confirmar(
        'El catálogo de stock de ESTA unidad vuelve a como viene de fábrica. Las demás unidades ' +
          'y los cierres ya registrados NO se tocan.',
        function () {
          if (!intentar(() => S.resetStock(null, unidadCtx()))) return;
          U.toast('Catálogo de stock restaurado.', 'info');
          avisarCambio();
        },
        'Sí, restaurar'
      );
    });

    $('#tablaStock').addEventListener('change', function (e) {
      const inp = e.target.closest('[data-stock-actual]');
      if (!inp) return;
      if (!A.exigir('stock')) return pintarStock();
      try {
        S.ajustarStockActual(inp.dataset.stockActual, inp.value, 'Ajuste manual desde el panel');
        U.toast('Stock actualizado.');
        avisarCambio();
      } catch (err) {
        U.toast(err.message, 'error');
        pintarStock();
      }
    });

    $('#tablaStock').addEventListener('click', function (e) {
      const ed = e.target.closest('[data-editar-stock]');
      if (ed) return editarProductoStock(ed.dataset.editarStock);

      const ac = e.target.closest('[data-activar-stock]');
      if (ac) {
        if (!A.exigir('stock')) return;
        const p = S.getStock({ todos: true }).find((x) => x.codigo === ac.dataset.activarStock);
        if (!intentar(() => S.activarProductoStock(p.codigo, !p.activo))) return;
        U.toast(
          p.activo
            ? 'Producto desactivado. No aparecerá en los cierres nuevos; los anteriores no cambian.'
            : 'Producto activo de nuevo.',
          'info'
        );
        return avisarCambio();
      }
    });
  }

  /* Cómo se pinta cada estado. Un solo sitio, para que la tabla, los
     chips y la lista de "por pedir" digan siempre lo mismo. */
  const PINTA_ESTADO = {
    normal: { badge: 'badge--verde', punto: '🟢', nombre: 'Stock normal', corto: 'Normal' },
    bajo: { badge: 'badge--ambar', punto: '🟡', nombre: 'Stock bajo', corto: 'Bajo' },
    sin: { badge: 'badge--rojo', punto: '🔴', nombre: 'Sin stock', corto: 'Sin stock' },
  };

  function pintarStock() {
    /* La sucursal la manda el selector global del panel. El catálogo de
       stock es de la EMPRESA —`stockActual` es uno solo—, así que al
       elegir una sede se miran las existencias que ESA sede contó en su
       último cierre. Ver store.estadoAbastecimiento(). */
    const suc = unidadCtx();
    const area = $('#fAreaStock').value || undefined;
    const texto = $('#fBuscarStock').value || undefined;

    const abast = S.estadoAbastecimiento({ sucursalId: suc, area: area, texto: texto });
    const r = abast.resumen;

    // --- Tarjetas
    $('#kpisStock').innerHTML =
      kpi('Total productos', r.total, 'Activos en el catálogo') +
      kpi('🟢 Stock normal', r.normal, 'Por encima del mínimo', 'verde') +
      kpi('🟡 Stock bajo', r.bajo, r.bajo ? 'Conviene reponer' : 'Ninguno', r.bajo ? 'ambar' : '') +
      kpi('🔴 Sin stock', r.sin, r.sin ? 'Agotados' : 'Ninguno', r.sin ? 'rojo' : '');

    // --- De dónde sale el número que se está mirando
    const fuente =
      'Stock de <b>' + U.esc(abast.sucursalNombre) + '</b>. Se parte de lo que la unidad contó en su ' +
      'último cierre (▣) o, si nunca lo contó, del stock registrado en el producto, y se le restan ' +
      'las <b>ventas de la jornada abierta</b>: eso es lo que debería quedar ahora, con la misma ' +
      'cuenta del <b>cruce de inventario</b> (partida + entradas − vendido). ' +
      'Los productos de otras unidades no aparecen aquí.';

    /* En una instalación nueva el catálogo viene sin cantidades ni
       mínimos, así que TODO sale en rojo. Es correcto —cero es cero—
       pero sin esta línea parece una alarma en vez de un catálogo por
       estrenar. El mínimo se configura en Editar, producto a producto. */
    const avisoMinimos = r.sinMinimo
      ? ' <span class="ambar">· ' + r.sinMinimo + ' producto' + (r.sinMinimo === 1 ? '' : 's') +
        ' sin stock mínimo configurado: sin mínimo no puede haber aviso de stock bajo. ' +
        'Se define en <b>Editar</b>.</span>'
      : '';

    $('#fuenteStock').innerHTML = fuente + avisoMinimos;

    // --- Filtros rápidos
    const inactivos = S.getStock({ todos: true, area: area, texto: texto, sucursalId: suc }).filter((p) => !p.activo);
    const chips = [
      { id: '', etiqueta: 'Todos', n: r.total },
      { id: 'normal', etiqueta: '🟢 Stock normal', n: r.normal },
      { id: 'bajo', etiqueta: '🟡 Stock bajo', n: r.bajo },
      { id: 'sin', etiqueta: '🔴 Sin stock', n: r.sin },
      { id: 'inactivos', etiqueta: 'Inactivos', n: inactivos.length },
    ];
    $('#chipsStock').innerHTML = chips
      .map(
        (c) =>
          '<button class="btn btn--sm ' +
          (filtroStock === c.id ? 'btn--azul' : 'btn--fantasma') +
          '" data-chip-stock="' + c.id + '">' + c.etiqueta + ' (' + c.n + ')</button>'
      )
      .join('');

    // --- Tabla
    const lista =
      filtroStock === 'inactivos'
        ? inactivos.map((p) => Object.assign({}, p, { existencia: p.stockActual, estado: null }))
        : abast.productos.filter((p) => !filtroStock || p.estado === filtroStock);

    if (!lista.length) {
      $('#tablaStock').innerHTML =
        '<tr><td colspan="8"><div class="vacio" style="border:0">Sin resultados.</div></td></tr>';
      return pintarPorPedir(abast);
    }

    $('#tablaStock').innerHTML = lista
      .map(function (p) {
        const e = PINTA_ESTADO[p.estado];
        /* El stock actual se edita aquí cuando el producto es SÓLO de esta
           unidad y todavía no tiene conteo de cierre: entonces el número
           del producto es el de la unidad. Si ya se contó, manda el cierre;
           si lo comparte con otra unidad (datos anteriores a las unidades),
           no se toca desde aquí para no mover el de la otra. */
        const exclusivo = (p.sucursales || []).length === 1;
        const editable = p.activo && p.origen === 'catalogo' && exclusivo;
        const celdaExistencia = editable
          ? '<input class="input num derecha" type="number" min="0" step="1" data-stock-actual="' +
            p.codigo + '" value="' + p.stockActual + '" style="width:100px;padding:7px 10px">'
          : '<b class="num">' + (p.existencia != null ? p.existencia : p.stockActual) + '</b>' +
            (p.origen === 'cierre'
              ? ' <span class="mini tenue" title="Saldo del último cierre de esta unidad">▣</span>'
              : '') +
            (!exclusivo
              ? ' <span class="mini tenue" title="Producto compartido con otra unidad (anterior a las unidades)">⇄</span>'
              : '');

        /* Lo que se movió hoy, debajo del número de partida. Sólo se
           escribe cuando hubo movimiento: una línea que siempre dice
           «−0» es ruido en una tabla que se lee de un vistazo. */
        const movido = (p.vendidoHoy || 0) || (p.entradasHoy || 0);
        const celdaQuedan = !movido
          ? ''
          : '<div class="mini tenue nowrap" style="margin-top:3px">' +
            (p.entradasHoy
              ? p.entradasIncluidas
                ? '<span class="verde" title="Las entradas de hoy ya están sumadas en el stock de arriba">incluye +' + p.entradasHoy + ' de hoy</span> '
                : '<span class="verde">+' + p.entradasHoy + '</span> '
              : '') +
            (p.vendidoHoy ? '−' + p.vendidoHoy + ' vendido ' : '') +
            '· quedan <b class="num">' + p.quedan + '</b></div>';

        return (
          '<tr' + (!p.activo ? ' style="opacity:.55"' : '') + '>' +
          '<td class="mono"><b>' + U.esc(p.codigo) + '</b></td>' +
          '<td><b>' + U.esc(p.nombre) + '</b></td>' +
          '<td class="mini">' + U.esc(p.categoria) + '</td>' +
          '<td><span class="badge badge--linea">' +
          (p.area === 'bar' ? '🍺 Bar' : '🍽️ Comidas') + '</span></td>' +
          '<td class="mini tenue">' + U.esc(p.unidad) + '</td>' +
          '<td class="derecha nowrap">' + celdaExistencia + celdaQuedan + '</td>' +
          '<td class="col-num">' + (p.stockMinimo || '—') + '</td>' +
          '<td class="nowrap">' +
          (!p.activo
            ? '<span class="badge badge--gris">Inactivo</span> '
            : '<span class="badge ' + e.badge + '">' + e.punto + ' ' + e.corto + '</span> ') +
          '<button class="btn btn--fantasma btn--xs" data-editar-stock="' + p.codigo + '">Editar</button> ' +
          '<button class="btn btn--fantasma btn--xs" data-activar-stock="' + p.codigo + '">' +
          (p.activo ? 'Desactivar' : 'Activar') + '</button>' +
          '</td></tr>'
        );
      })
      .join('');

    pintarPorPedir(abast);
  }

  /* --- 🛒 Productos por pedir -----------------------------------
     Lista de REFERENCIA. No crea órdenes de compra ni mueve nada: dice
     qué está en cero o bajo mínimo y cuánto faltaría para volver al
     mínimo. La decisión de comprar sigue siendo de una persona. */
  function pintarPorPedir(abast) {
    const nodo = $('#porPedirStock');
    if (!nodo) return;

    const lista = abast.porPedir;
    const puedeEntradas = A.puede('entradas');

    if (!lista.length) {
      return (nodo.innerHTML =
        '<div class="caja"><h3>🛒 Productos por pedir</h3>' +
        '<div class="vacio" style="border:0">Nada por pedir: ningún producto activo está en cero ni bajo mínimo.</div>' +
        '</div>');
    }

    nodo.innerHTML =
      '<div class="caja">' +
      '<div class="fila fila--entre mb-8" style="flex-wrap:wrap;gap:10px">' +
      '<h3 style="margin:0">🛒 Productos por pedir (' + lista.length + ')</h3>' +
      '<span class="mini tenue">' + U.esc(abast.sucursalNombre) + '</span>' +
      '</div>' +
      '<p class="mini tenue">La cantidad sugerida es <b>mínimo − actual</b>, sólo como referencia. ' +
      'El sistema no genera órdenes de compra.</p>' +
      /* Aviso necesario: registrar la entrada NO mueve el stock actual.
         En este sistema las entradas alimentan el campo EN del cruce, y
         el stock se actualiza a mano o al aplicar los saldos de un
         cierre. Sin esta línea, la gente esperaría que el semáforo
         cambiara solo al recibir la mercancía. */
      (NASCAR.Remoto && NASCAR.Remoto.activo
        ? '<p class="mini ambar">Registrar la entrada suma al stock actual y alimenta el campo <b>EN</b> ' +
          'del cruce de esa jornada. Las ventas no lo descuentan: el stock se corrige a mano aquí, ' +
          'o de una vez al aplicar los saldos de un cierre.</p>'
        : '<p class="mini ambar">Registrar la entrada no cambia por sí sola el stock actual: ' +
          'alimenta el campo <b>EN</b> del cruce de esa jornada. El stock se actualiza a mano aquí, ' +
          'o de una vez al aplicar los saldos de un cierre.</p>') +
      '<div class="tabla-wrap"><table class="tabla"><thead><tr>' +
      '<th>Producto</th><th class="col-num">Stock actual</th><th class="col-num">Stock mínimo</th>' +
      '<th class="col-num">Diferencia</th><th>Estado</th><th class="derecha">Acciones</th>' +
      '</tr></thead><tbody>' +
      lista
        .map(function (p) {
          const e = PINTA_ESTADO[p.estado];
          return (
            '<tr><td><b>' + U.esc(p.nombre) + '</b>' +
            '<div class="mini tenue mono">' + U.esc(p.codigo) + ' · ' + U.esc(p.unidad) + '</div></td>' +
            '<td class="col-num"><b>' + p.existencia + '</b></td>' +
            '<td class="col-num">' + (p.stockMinimo || '—') + '</td>' +
            '<td class="col-num">' +
            (p.sinMinimo
              ? '<span class="mini tenue">sin mínimo</span>'
              : '<b class="ambar">+' + p.sugerido + '</b>') +
            '</td>' +
            '<td><span class="badge ' + e.badge + '">' + e.punto + ' ' + e.corto + '</span></td>' +
            '<td class="derecha nowrap">' +
            '<button class="btn btn--fantasma btn--xs" data-ver-producto="' + p.codigo + '">Ver producto</button> ' +
            (puedeEntradas
              ? '<button class="btn btn--fantasma btn--xs" data-pedir-entrada="' + p.codigo +
                '" data-cantidad="' + p.sugerido + '">Registrar entrada</button>'
              : '') +
            '</td></tr>'
          );
        })
        .join('') +
      '</tbody></table></div></div>';
  }

  /* =================================================================
     ⇄ GRUPOS DE CAMBIO (migración 60)
     Productos de stock que se entregan uno por otro: la gaseosa 1.5 del
     combo puede ser Postobón, Coca-Cola o Ginger. Aquí se ven todos los
     grupos, con sus integrantes y los platos que preguntan al vender.
     ================================================================= */
  function abrirGruposCambio() {
    if (!A.exigir('stock')) return;
    const m = U.modal({ titulo: '⇄ Grupos de cambio', ancho: 620, contenido: '<div id="gcCuerpo"></div>' });
    let grupos = [];

    function pintar() {
      grupos = S.gruposCambio();
      U.$('#gcCuerpo', m.raiz).innerHTML =
        '<p class="mini tenue" style="margin-top:0">Los productos de un mismo grupo se pueden entregar uno por otro. ' +
        'En los platos marcados con <b>⇄ se elige</b> (en el producto de stock de su receta) la caja pregunta cuál va ' +
        'y se descuenta ése. Si el elegido cuesta más suelto en la carta, el plato cobra la diferencia.</p>' +
        (grupos.length
          ? grupos.map((g, i) =>
              '<div class="caja-datos" style="margin-bottom:10px">' +
              '<div class="fila" style="justify-content:space-between;gap:8px;align-items:center">' +
              '<b>⇄ ' + U.esc(g.nombre) + '</b>' +
              '<button class="btn btn--fantasma btn--xs" data-gc-editar="' + i + '">Editar</button></div>' +
              '<div class="mini" style="margin-top:4px">' +
              g.insumos.map((x) => U.esc(x.nombre) + (x.activo ? '' : ' <i class="tenue">(inactivo)</i>')).join(' · ') + '</div>' +
              '<div class="mini tenue" style="margin-top:4px">' +
              (g.combos.length
                ? 'Se elige al vender: ' + g.combos.map(U.esc).join(', ')
                : 'Ningún plato lo pregunta todavía: márcalo con ⇄ en el producto de stock de su receta.') +
              (g.insumos.length < 2 ? ' <b class="ambar">Con un solo producto no hay entre qué elegir.</b>' : '') +
              '</div></div>').join('')
          : '<div class="vacio"><p class="mini">Todavía no hay grupos de cambio.</p></div>') +
        '<div class="fila fila--fin"><button class="btn btn--rojo" id="gcNuevo">+ Nuevo grupo</button></div>';
    }

    m.raiz.addEventListener('click', function (e) {
      const ed = e.target.closest('[data-gc-editar]');
      if (ed) return editarGrupoCambio(grupos[Number(ed.dataset.gcEditar)], pintar);
      if (e.target.closest('#gcNuevo')) return editarGrupoCambio(null, pintar);
    });
    pintar();
  }

  function editarGrupoCambio(g, alGuardar) {
    const dentro = g ? g.insumos.map((x) => x.codigo) : [];
    // Los del bar primero: ahí suelen estar los que se cambian (gaseosas)
    const stock = S.getStock({ todos: true }).slice().sort(function (a, b) {
      if (a.area !== b.area) return a.area === 'bar' ? -1 : 1;
      return a.nombre.localeCompare(b.nombre, 'es');
    });

    const m = U.modal({
      titulo: g ? 'Editar «' + g.nombre + '»' : 'Nuevo grupo de cambio',
      ancho: 520,
      contenido:
        '<label class="campo"><span>Nombre del grupo <i class="req">*</i></span>' +
        '<input class="input" id="geNombre" maxlength="40" value="' + U.esc(g ? g.nombre : '') + '" placeholder="Ej. Gaseosa 1.5"></label>' +
        '<div class="campo"><span>¿Qué productos de stock se entregan uno por otro?</span>' +
        '<input class="input" id="geBusca" placeholder="Buscar…" autocomplete="off">' +
        '<div class="lista-check" id="geLista">' +
        stock.map((x) => {
          const otro = String(x.grupoCambio || '').trim();
          return '<label class="lista-check__fila" data-busca="' + U.esc((x.nombre + ' ' + x.codigo).toLowerCase()) + '">' +
            '<input type="checkbox" value="' + U.esc(x.codigo) + '"' + (dentro.indexOf(x.codigo) >= 0 ? ' checked' : '') + '>' +
            '<b>' + U.esc(x.nombre) + '</b>' +
            '<i>' + U.esc(x.codigo) + (otro && dentro.indexOf(x.codigo) < 0 ? ' · hoy en «' + U.esc(otro) + '»' : '') +
            (x.activo === false ? ' · inactivo' : '') + '</i></label>';
        }).join('') +
        '</div><span class="mini tenue">Un producto está en un solo grupo: si lo marcas aquí, sale del que tenga.</span></div>' +
        '<div class="fila" style="justify-content:space-between;gap:8px">' +
        (g ? '<button class="btn btn--fantasma" id="geQuitar">Quitar grupo</button>' : '<span></span>') +
        '<span><button class="btn btn--fantasma" id="geNo">Cancelar</button> ' +
        '<button class="btn btn--rojo" id="geSi">Guardar</button></span></div>',
    });

    U.$('#geBusca', m.raiz).addEventListener('input', function () {
      const q = this.value.trim().toLowerCase();
      U.$$('#geLista .lista-check__fila', m.raiz).forEach(function (f) {
        const visible = !q || f.dataset.busca.indexOf(q) >= 0 || f.querySelector('input').checked;
        f.classList.toggle('oculto', !visible);
      });
    });

    let enviando = false;
    function guardar(codigos, mensaje) {
      if (enviando) return;
      enviando = true;
      try {
        S.guardarGrupoCambio({ nombre: U.$('#geNombre', m.raiz).value, anterior: g ? g.nombre : '', codigos: codigos });
      } catch (err) {
        enviando = false;
        return U.toast(err.message, 'error');
      }
      m.cerrar();
      U.toast(mensaje);
      if (alGuardar) alGuardar();
      avisarCambio();
    }

    U.$('#geNo', m.raiz).onclick = m.cerrar;
    U.$('#geSi', m.raiz).onclick = function () {
      const codigos = U.$$('#geLista input:checked', m.raiz).map((i) => i.value);
      if (codigos.length < 2)
        return U.toast('Marca al menos dos productos: con uno solo no hay entre qué elegir.', 'error');
      guardar(codigos, g ? 'Grupo actualizado.' : 'Grupo creado.');
    };
    const quitar = U.$('#geQuitar', m.raiz);
    if (quitar)
      quitar.onclick = function () {
        U.confirmar(
          'Los productos de «' + g.nombre + '» dejan de ser intercambiables y los platos ya no preguntan cuál va. ' +
            'Las ventas ya hechas no cambian.',
          () => guardar([], 'Grupo quitado.'),
          'Quitar grupo'
        );
      };
  }

  function editarProductoStock(codigo) {
    if (!A.exigir('stock')) return;
    /* El stock que se ve y se edita es el de la sede elegida en el panel.
       Si el producto no es de esa sede, se cae al catálogo completo. */
    const uStock = unidadCtx();
    const p = codigo
      ? S.getStock({ todos: true, sucursalId: uStock }).find((x) => x.codigo === codigo) ||
        S.getStock({ todos: true }).find((x) => x.codigo === codigo)
      : { codigo: '', nombre: '', categoria: '', area: 'comidas', unidad: 'unidad',
          activo: true, stockActual: 0, stockMinimo: 0, ventaRefIds: [], sucursales: [unidadCtx()] };

    /* Si esta sede ya lo contó en un cierre, el día arranca de ese conteo
       y el «stock actual» del producto no se usa para nada: el campo se
       muestra bloqueado con el último conteo, para que no parezca que
       cambiarlo mueve algo. Ver store.existenciasDeSucursal(). */
    const conteo = codigo && uStock ? S.existenciasDeSucursal(uStock) : null;
    const contado = !!(conteo && Object.prototype.hasOwnProperty.call(conteo.saldos, codigo));

    /* Inventario y carta son cosas distintas: el producto de stock
       (lo que se cuenta) sólo se enlaza con un producto de la carta de
       SU unidad (lo que se vende). */
    const carta = S.getCarta({ todas: true }).filter((c) =>
      (c.sucursales || []).some((x) => (p.sucursales || []).map(Number).indexOf(Number(x)) >= 0)
    );

    // (60) Los grupos de cambio que ya existen, para elegir de la lista
    const grupos = S.gruposCambio ? S.gruposCambio() : [];
    const grupoActual = String(p.grupoCambio || '').trim().replace(/\s+/g, ' ');

    const m = U.modal({
      titulo: codigo ? 'Editar producto de stock' : 'Nuevo producto de stock',
      ancho: 560,
      contenido:
        '<div class="rejilla-2">' +
        '<label class="campo"><span>Código <i class="req">*</i></span>' +
        '<input class="input mono" id="sCodigo" value="' + U.esc(p.codigo) + '" placeholder="Ej. C028"></label>' +
        '<label class="campo"><span>Nombre <i class="req">*</i></span>' +
        '<input class="input" id="sNombre" value="' + U.esc(p.nombre) + '" placeholder="Ej. Cerveza importada"></label>' +
        '<label class="campo"><span>Categoría</span>' +
        '<input class="input" id="sCategoria" value="' + U.esc(p.categoria) + '" placeholder="Ej. Embotellados"></label>' +
        '<label class="campo"><span>Área <i class="req">*</i></span>' +
        '<select class="select" id="sArea">' +
        NASCAR.AREAS.map((a) => '<option value="' + a.id + '"' + (a.id === p.area ? ' selected' : '') + '>' +
          a.icono + ' ' + a.nombre + '</option>').join('') +
        '</select></label>' +
        '<label class="campo"><span>Unidad de conteo</span>' +
        '<input class="input" id="sUnidad" value="' + U.esc(p.unidad) + '" placeholder="unidad, botella, porción…"></label>' +
        '<label class="campo"><span>Stock actual' +
        ((p.sucursales || []).length > 1 ? ' en ' + U.esc((U.sucursal(uStock) || {}).nombre || 'esta sede') : '') +
        '</span>' +
        (contado
          ? '<input class="input" type="number" id="sActual" value="' + Number(conteo.saldos[codigo]) +
            '" disabled title="Ya se contó en un cierre: se cambia corrigiendo el cierre">' +
            '<span class="mini tenue">▣ Último conteo: <b>' + Number(conteo.saldos[codigo]) + '</b>, del ' +
            fechaDdMm(conteo.fuente[codigo]) + '. El día arranca de este número; ' +
            'para cambiarlo se corrige ese cierre.</span>'
          : '<input class="input" type="number" min="0" step="1" id="sActual" value="' + Number(p.stockActual) + '">' +
            '<span class="mini tenue">Punto de partida mientras esta sede no lo cuente en un cierre.</span>') +
        '</label>' +
        '<label class="campo"><span>Stock mínimo</span>' +
        '<input class="input" type="number" min="0" step="1" id="sMinimo" value="' + Number(p.stockMinimo) + '"></label>' +
        '</div>' +

        '<p class="mini tenue" style="margin:-4px 0 12px">Unidad: ' + (p.sucursales || []).map(badgeUnidad).join(' ') + '</p>' +
        /* (58) Insumos con el mismo grupo se cambian uno por otro al vender
           un plato marcado con ⇄: la gaseosa 1.5 del combo puede ser
           Postobón, Coca-Cola o Ginger, y se descuenta la que se entregó. */
        /* (60) De una lista, no escrito: «Gaseosa 1.5» y «Gaseosa 1,5»
           serían dos grupos distintos sin que nadie lo note. */
        '<label class="campo"><span>Grupo de cambio (opcional)</span>' +
        '<select class="select" id="sGrupo"><option value="">— Ninguno —</option>' +
        grupos.map((g) =>
          '<option value="' + U.esc(g.nombre) + '"' +
          (g.nombre.toLowerCase() === grupoActual.toLowerCase() ? ' selected' : '') + '>' +
          U.esc(g.nombre) + ' (' + g.insumos.length + ')</option>').join('') +
        '<option value="__nuevo">➕ Crear grupo nuevo…</option></select>' +
        '<input class="input oculto" id="sGrupoNuevo" maxlength="40" placeholder="Nombre del grupo nuevo, ej. Gaseosa 1.5" style="margin-top:6px">' +
        '<span class="mini tenue">Los productos del mismo grupo se pueden entregar uno por otro ' +
        '(Postobón 1.5, Coca-Cola 1.5, Ginger 1.5). En los platos marcados con <b>⇄</b> se elige al vender ' +
        'cuál va, y se descuenta ése. Los grupos se ven todos en Stock → ⇄ Grupos de cambio.</span></label>' +
        /* Decía «¿qué productos descuentan este stock?», y no es lo que
           pasa: vender NO mueve el «stock actual», que es lo último que
           se contó. Lo que hace es sumar a la Z del cruce. La pregunta
           ahora dice lo que de verdad ocurre. */
        '<div class="campo"><span>¿Qué productos de la carta gastan este insumo?</span>' +
        (carta.length
          ? '<input class="input" id="sBuscaRef" placeholder="Buscar en la carta…" autocomplete="off">' +
            '<div class="lista-check" id="sRefs">' +
            carta
              .map(
                (c) =>
                  '<label class="lista-check__fila" data-busca="' +
                  U.esc((c.nombre + ' ' + (c.categoria || '')).toLowerCase()) + '">' +
                  '<input type="checkbox" value="' + U.esc(c.id) + '"' +
                  (p.ventaRefIds.indexOf(c.id) >= 0 ? ' checked' : '') + '>' +
                  '<b>' + U.esc(c.nombre) + '</b>' +
                  (c.categoria ? '<i>' + U.esc(c.categoria) + '</i>' : '') +
                  /* Cuánto gasta ESE plato de ESTE insumo. Un pollo entero
                     gasta 2 alas. Sólo se habilita con la casilla marcada:
                     una cantidad de algo que no se gasta no quiere decir
                     nada. */
                  '<span class="lista-check__cant">' +
                  '<input type="number" min="0.001" step="any" class="input input--xs" ' +
                  'data-cant="' + U.esc(c.id) + '" ' +
                  'value="' + ((p.ventaCantidades || {})[c.id] || 1) + '" ' +
                  'title="Cuánto gasta cada venta de este plato"' +
                  (p.ventaRefIds.indexOf(c.id) >= 0 ? '' : ' disabled') + '>' +
                  '<i>' + U.esc(p.unidad || 'unidad') + '</i></span>' +
                  // (58) ⇄: al vender este plato se elige cuál del grupo va
                  '<span class="mini nowrap" title="Al vender este plato se elige cuál del grupo de cambio va">' +
                  '<input type="checkbox" data-camb="' + U.esc(c.id) + '"' +
                  ((p.ventaCambiables || {})[c.id] ? ' checked' : '') +
                  (p.ventaRefIds.indexOf(c.id) >= 0 ? '' : ' disabled') + '> ⇄ se elige</span>' +
                  '</label>'
              )
              .join('') +
            '</div>'
          : '<p class="mini ambar">Esta unidad todavía no tiene carta. Crea los platos primero.</p>') +
        '<span class="mini tenue">Marca los platos y escribe <b>cuánto gasta cada uno</b>: ' +
        'un pollo entero gasta 2 alas, así que vender un pollo suma 2 a las alas. ' +
        'Un plato puede gastar varios insumos a la vez.<br>' +
        'Vender <b>no baja</b> el stock actual de arriba, que es lo que ' +
        'contaste la última vez: lo que hace es sumar a <b>Z</b> (vendido) en el ' +
        '<b>cruce de inventario</b>, que es donde se ve lo que debería quedar ' +
        '(inicial + entradas − vendido) y se compara con el conteo del cierre. ' +
        'Sin ningún plato marcado, Z queda en 0.' +
        '<b id="sRefsN" class="bloque-n"></b></span></div>' +

        '<label class="fila mini" style="gap:8px;margin:6px 0 16px">' +
        '<input type="checkbox" id="sActivo"' + (p.activo ? ' checked' : '') +
        ' style="accent-color:var(--verde);width:18px;height:18px"> Activo (aparece en los cierres nuevos)</label>' +

        '<div class="fila fila--fin">' +
        '<button class="btn btn--fantasma" id="sNo">Cancelar</button>' +
        '<button class="btn btn--rojo" id="sSi">Guardar</button></div>',
    });

    /* Qué platos van marcados y cuánto gasta cada uno. Se devuelven como
       pares, que es como los guarda el store (ver normalizarConsumo). */
    const marcados = () =>
      U.$$('#sRefs input[type="checkbox"]:checked:not([data-camb])', m.raiz).map(function (i) {
        const campo = U.$('[data-cant="' + i.value + '"]', m.raiz);
        const n = campo ? Number(campo.value) : 1;
        const camb = U.$('[data-camb="' + i.value + '"]', m.raiz);
        return { refId: i.value, cantidad: n > 0 ? n : 1, cambiable: !!(camb && camb.checked) };
      });

    function contarRefs() {
      const n = U.$('#sRefsN', m.raiz);
      if (!n) return;
      const cuantos = marcados().length;
      n.textContent = cuantos === 0 ? 'Ninguno marcado'
        : cuantos === 1 ? '1 producto marcado'
        : cuantos + ' productos marcados';
    }

    const lista = U.$('#sRefs', m.raiz);
    if (lista) {
      lista.addEventListener('change', function (e) {
        /* La cantidad sigue a la casilla: desmarcar la apaga, marcar la
           enciende. Así no queda un número editable que no se usa. */
        const caja = e.target.closest('input[type="checkbox"]:not([data-camb])');
        if (caja) {
          const campo = U.$('[data-cant="' + caja.value + '"]', m.raiz);
          if (campo) {
            campo.disabled = !caja.checked;
            if (caja.checked && !(Number(campo.value) > 0)) campo.value = 1;
          }
          // ⇄ sólo tiene sentido en un plato marcado
          const camb = U.$('[data-camb="' + caja.value + '"]', m.raiz);
          if (camb) {
            camb.disabled = !caja.checked;
            if (!caja.checked) camb.checked = false;
          }
        }
        contarRefs();
      });
      contarRefs();
    }

    const busca = U.$('#sBuscaRef', m.raiz);
    if (busca)
      busca.addEventListener('input', function () {
        const q = busca.value.trim().toLowerCase();
        U.$$('#sRefs .lista-check__fila', m.raiz).forEach(function (f) {
          // Lo ya marcado no se esconde nunca: si no, se pierde de vista
          const visible = !q || f.dataset.busca.indexOf(q) >= 0 || f.querySelector('input').checked;
          f.classList.toggle('oculto', !visible);
        });
      });

    // «Crear grupo nuevo…» abre el campo para escribir su nombre (una sola vez)
    const selGrupo = U.$('#sGrupo', m.raiz);
    const nuevoGrupo = U.$('#sGrupoNuevo', m.raiz);
    selGrupo.addEventListener('change', function () {
      nuevoGrupo.classList.toggle('oculto', selGrupo.value !== '__nuevo');
      if (selGrupo.value === '__nuevo') nuevoGrupo.focus();
    });
    function grupoElegido() {
      if (selGrupo.value !== '__nuevo') return selGrupo.value;
      const escrito = nuevoGrupo.value.trim().replace(/\s+/g, ' ');
      if (escrito.length < 2) throw new Error('Escribe el nombre del grupo nuevo (por ejemplo «Gaseosa 1.5»).');
      // Si ya existe (con otras mayúsculas), es ése: no nace uno repetido
      const ya = grupos.find((g) => g.nombre.toLowerCase() === escrito.toLowerCase());
      return ya ? ya.nombre : escrito;
    }

    U.$('#sNo', m.raiz).onclick = m.cerrar;
    U.$('#sSi', m.raiz).onclick = function () {
      try {
        const datos = {
          codigo: U.$('#sCodigo', m.raiz).value.trim(),
          nombre: U.$('#sNombre', m.raiz).value.trim(),
          categoria: U.$('#sCategoria', m.raiz).value.trim() || 'General',
          area: U.$('#sArea', m.raiz).value,
          unidad: U.$('#sUnidad', m.raiz).value.trim() || 'unidad',
          stockActual: U.$('#sActual', m.raiz).value,
          stockMinimo: U.$('#sMinimo', m.raiz).value,
          ventaRefIds: marcados(),
          grupoCambio: grupoElegido(),
          activo: U.$('#sActivo', m.raiz).checked,
          sucursales: p.sucursales,
          unidadStock: uStock,
        };
        // Ya contado: el stock no se manda, así que no cambia
        if (contado) delete datos.stockActual;
        S.guardarProductoStock(datos, codigo);
      } catch (err) {
        return U.toast(err.message, 'error');
      }
      m.cerrar();
      U.toast(codigo ? 'Producto de stock actualizado.' : 'Producto agregado al stock y a los cierres.');
      avisarCambio();
    };
  }

  /* =================================================================
     👥  USUARIOS
     ================================================================= */
  function conectarUsuarios() {
    $('#btnNuevoUsuario').addEventListener('click', () => editarUsuario(null));

    $('#tablaUsuarios').addEventListener('click', function (e) {
      const ed = e.target.closest('[data-editar-usuario]');
      if (ed) return editarUsuario(ed.dataset.editarUsuario);

      const ac = e.target.closest('[data-activar-usuario]');
      if (ac) {
        if (!A.exigir('usuarios')) return;
        const u = S.getUsuario(ac.dataset.activarUsuario);
        const yo = A.getUsuarioActual();
        if (yo && yo.usuarioId === u.id && u.activo)
          return U.toast('No puedes desactivar tu propio usuario.', 'error');
        if (!intentar(() => S.activarUsuario(u.id, !u.activo))) return;
        U.toast(u.activo ? 'Usuario desactivado.' : 'Usuario activado.', 'info');
        return avisarCambio();
      }
    });
  }

  function pintarUsuarios() {
    const lista = S.getUsuarios({ todos: true });
    const yo = A.getUsuarioActual();

    $('#kpisUsuarios').innerHTML =
      kpi('Usuarios activos', lista.filter((u) => u.activo !== false).length, 'Pueden entrar al sistema', 'verde') +
      kpi('Roles en uso', new Set(lista.map((u) => u.rol)).size, 'de ' + A.rolesDeEmpresa().length + ' disponibles') +
      kpi('Sesión actual', yo ? U.esc(yo.nombre) : '—', yo ? A.nombreRol(yo.rol) : '', 'azul');

    $('#tablaUsuarios').innerHTML = lista
      .map(function (u) {
        const sedes = unidadesDe(u).map((id) => U.sucursal(id)).filter(Boolean);
        const esYo = yo && yo.usuarioId === u.id;
        return (
          '<tr' + (u.activo === false ? ' style="opacity:.55"' : '') + '>' +
          '<td><b>' + U.esc(u.nombre) + '</b>' + (esYo ? ' <span class="badge badge--azul">Tú</span>' : '') +
          '<br><span class="mini tenue mono">' + U.esc(u.usuario) + '</span></td>' +
          '<td>' + A.iconoRol(u.rol) + ' ' + U.esc(A.nombreRol(u.rol)) + '</td>' +
          /* Ninguna marcada es «todas»: no es lo mismo que no tener acceso
             a ninguna, y la tabla tiene que decirlo con esa palabra. */
          '<td class="mini">' +
          (!sedes.length
            ? '<span class="tenue">Todas</span>'
            : sedes.length <= 2
            ? U.esc(sedes.map((x) => x.corto).join(' · '))
            : '<span title="' + U.esc(sedes.map((x) => x.nombre).join(', ')) + '">' +
              sedes.length + ' unidades</span>') +
          '</td>' +
          '<td class="mini mono">' + '••••' + '</td>' +
          '<td>' + (u.activo === false
            ? '<span class="badge badge--gris">Inactivo</span>'
            : '<span class="badge badge--verde">Activo</span>') + '</td>' +
          '<td class="nowrap">' +
          '<button class="btn btn--fantasma btn--xs" data-editar-usuario="' + u.id + '">Editar</button> ' +
          '<button class="btn btn--fantasma btn--xs" data-activar-usuario="' + u.id + '">' +
          (u.activo === false ? 'Activar' : 'Desactivar') + '</button>' +
          '</td></tr>'
        );
      })
      .join('');
  }

  /* En qué unidades trabaja alguien. `sucursalId` es el atajo de cuando
     es UNA sola —lo leen la sesión y medio panel—, y `unidades` la lista
     cuando son varias. Vacío significa todas, también las que se abran
     después. */
  function unidadesDe(u) {
    if (!u) return [];
    if (u.sucursalId) return [Number(u.sucursalId)];
    return ((u.unidades || []).map(Number)).filter(Boolean);
  }

  function editarUsuario(usuarioId) {
    if (!A.exigir('usuarios')) return;
    const u = usuarioId
      ? S.getUsuario(usuarioId)
      : { id: '', nombre: '', usuario: '', pin: '', rol: 'mesero', sucursalId: null, activo: true };

    const sucursales = S.getSucursales({ todas: true });
    const asignadas = unidadesDe(u);
    // Con la base de datos el PIN está cifrado: al editar no se muestra y vacío = no cambia
    const conBase = !!(NASCAR.Remoto && NASCAR.Remoto.activo);
    const pinOpcional = !!usuarioId && !u.pin;

    const m = U.modal({
      titulo: usuarioId ? 'Editar usuario' : 'Nuevo usuario',
      ancho: 520,
      contenido:
        '<div class="rejilla-2">' +
        '<label class="campo"><span>Nombre <i class="req">*</i></span>' +
        '<input class="input" id="uNombre" value="' + U.esc(u.nombre) + '" placeholder="Ej. María Rodríguez"></label>' +
        '<label class="campo"><span>Usuario de acceso <i class="req">*</i></span>' +
        '<input class="input mono" id="uUsuario" value="' + U.esc(u.usuario) + '" placeholder="mesero2"></label>' +
        '<label class="campo"><span>PIN (4 a 6 dígitos)' + (pinOpcional ? '' : ' <i class="req">*</i>') + '</span>' +
        '<input class="input mono" id="uPin" inputmode="numeric" maxlength="6" value="' + U.esc(u.pin || '') + '"' +
        (pinOpcional ? ' placeholder="Vacío = no cambia"' : '') + '></label>' +
        '<label class="campo"><span>Rol <i class="req">*</i></span>' +
        '<select class="select" id="uRol">' +
        /* Sólo roles de EMPRESA. El SuperAdmin es de la plataforma
           Taseca: no existe "NASCAR → SuperAdmin". */
        A.rolesDeEmpresa().map((k) => '<option value="' + k + '"' + (k === u.rol ? ' selected' : '') + '>' +
          A.ROLES[k].icono + ' ' + A.ROLES[k].nombre + '</option>').join('') +
        '</select></label>' +
        '</div>' +

        /* Varias unidades, no una o todas. Quien lleva dos locales los
           atiende los dos sin dos usuarios, y quien lleva uno sigue atado
           a ése. Se marca con casillas porque la pregunta es «¿en cuáles
           trabaja?», y a eso no se responde con una lista desplegable. */
        '<div class="campo"><span>Unidades en las que trabaja</span>' +
        '<div class="lista-check" id="uSedes">' +
        sucursales
          .map(
            (x) =>
              '<label class="lista-check__fila">' +
              '<input type="checkbox" value="' + x.id + '"' +
              (asignadas.indexOf(Number(x.id)) >= 0 ? ' checked' : '') + '>' +
              '<b>' + U.esc(x.nombre) + '</b>' +
              (x.activa === false ? '<i>inactiva</i>' : '') +
              '</label>'
          )
          .join('') +
        '</div>' +
        /* `<p>` y no `<span>`: dentro de un `.campo`, un `span` hijo es la
           ETIQUETA del campo y sale en mayúsculas. Esto es una frase. */
        '<p class="mini tenue" id="uSedesN" style="margin:6px 0 0"></p></div>' +

        '<div id="uDescRol" class="caja-datos"></div>' +

        '<label class="fila mini" style="gap:8px;margin:6px 0 16px">' +
        '<input type="checkbox" id="uActivo"' + (u.activo !== false ? ' checked' : '') +
        ' style="accent-color:var(--verde);width:18px;height:18px"> Puede entrar al sistema</label>' +

        (conBase
          ? '<p class="mini tenue" style="margin-bottom:16px">El PIN se guarda cifrado en la base de datos: nadie puede ' +
            'verlo, sólo cambiarlo.</p>'
          : '<p class="mini ambar" style="margin-bottom:16px">Este PIN no es seguridad real: sirve para ' +
            'separar perfiles mientras el sistema no tenga servidor.</p>') +

        '<div class="fila fila--fin">' +
        '<button class="btn btn--fantasma" id="uNo">Cancelar</button>' +
        '<button class="btn btn--rojo" id="uSi">Guardar</button></div>',
    });

    function pintarDescRol() {
      const rol = U.$('#uRol', m.raiz).value;
      const d = A.ROLES[rol];
      const permisos = d.permisos.indexOf('*') >= 0 ? Object.keys(A.PERMISOS) : d.permisos;
      U.$('#uDescRol', m.raiz).innerHTML =
        '<b>' + d.icono + ' ' + U.esc(d.nombre) + '</b>' +
        '<p class="mini tenue" style="margin:4px 0 8px">' + U.esc(d.descripcion) + '</p>' +
        '<div class="fila" style="gap:6px">' +
        permisos.map((p) => '<span class="badge badge--linea">' + U.esc(A.PERMISOS[p] || p) + '</span>').join('') +
        '</div>';
    }
    U.$('#uRol', m.raiz).addEventListener('change', pintarDescRol);
    pintarDescRol();

    /* Lo que significa lo marcado, en una línea y antes de guardar: que
       no haya que adivinar si «ninguna» es todas o es nada. */
    const sedesMarcadas = () => U.$$('#uSedes input:checked', m.raiz).map((x) => Number(x.value));

    function pintarSedesN() {
      const n = sedesMarcadas().length;
      U.$('#uSedesN', m.raiz).innerHTML =
        n === 0
          ? 'Sin marcar ninguna trabaja en <b>todas</b>, también en las que se abran después.'
          : n === 1
          ? 'Trabaja sólo en esa unidad: el selector de arriba le queda fijo.'
          : 'Puede moverse entre esas <b>' + n + '</b> unidades, y sólo entre ellas.';
    }
    U.$('#uSedes', m.raiz).addEventListener('change', pintarSedesN);
    pintarSedesN();

    U.$('#uNo', m.raiz).onclick = m.cerrar;
    U.$('#uSi', m.raiz).onclick = function () {
      try {
        S.guardarUsuario({
          id: u.id || undefined,
          nombre: U.$('#uNombre', m.raiz).value.trim(),
          usuario: U.$('#uUsuario', m.raiz).value.trim(),
          pin: U.$('#uPin', m.raiz).value.trim(),
          rol: U.$('#uRol', m.raiz).value,
          /* `sucursalId` sigue siendo el atajo de «una sola»: así la
             sesión, el selector de unidad y los permisos no se enteran
             de nada. Con cero o con varias, manda `unidades`. */
          unidades: sedesMarcadas(),
          sucursalId: sedesMarcadas().length === 1 ? sedesMarcadas()[0] : null,
          activo: U.$('#uActivo', m.raiz).checked,
        });
      } catch (err) {
        return U.toast(err.message, 'error');
      }
      m.cerrar();
      U.toast(usuarioId ? 'Usuario actualizado.' : 'Usuario creado.');
      avisarCambio();
    };
  }

  /* =================================================================
     ⚙️  CONFIGURACIÓN
     ================================================================= */
  function conectarConfig() {
    $('#btnGuardarConfig').addEventListener('click', guardarConfigGeneral);
    $('#btnNuevaSucursal').addEventListener('click', () => editarSucursal(null));

    $('#listaSucursalesAdmin').addEventListener('click', function (e) {
      const ed = e.target.closest('[data-editar-suc]');
      if (ed) return editarSucursal(Number(ed.dataset.editarSuc));

      const bar = e.target.closest('[data-barrios-suc]');
      if (bar) return editarBarriosDeSede(Number(bar.dataset.barriosSuc));

      const ver = e.target.closest('[data-ver-unidad]');
      if (ver) return verUnidad(Number(ver.dataset.verUnidad));

      // El enlace de domicilios de la sede, al portapapeles
      const enl = e.target.closest('[data-enlace-suc]');
      if (enl) return copiarEnlaceSede(Number(enl.dataset.enlaceSuc));

      // Cambiar la unidad en la que se trabaja (no requiere permisos de edición)
      const usar = e.target.closest('[data-usar-unidad]');
      if (usar) {
        try {
          S.setUnidadActiva(Number(usar.dataset.usarUnidad));
        } catch (err) {
          return U.toast(err.message, 'error');
        }
        U.toast('Ahora trabajas en ' + S.getUnidadActiva().nombre + '.');
        return avisarCambio();
      }

      const dm = e.target.closest('[data-domicilio-suc]');
      if (dm) {
        if (!A.exigir('config_sucursales')) return;
        const s = S.getSucursal(Number(dm.dataset.domicilioSuc));
        const activar = !S.recibeDomicilios(s);
        return U.confirmar(
          activar
            ? s.nombre + ' vuelve a recibir domicilios: la página de pedidos ofrece otra vez «Domicilio» en esta sede.'
            : 'Pausar los domicilios de ' + s.nombre + ': la página de pedidos deja de ofrecer «Domicilio» en esta sede ' +
              '(si la sede tiene dirección, el cliente puede pedir para recoger). Mesa, mostrador y los domicilios que ' +
              'tome el personal por teléfono siguen funcionando. Los pedidos que ya entraron no se tocan.',
          function () {
            try {
              S.configurarDomicilio(s.id, activar);
            } catch (err) {
              return U.toast(err.message, 'error');
            }
            U.toast(activar ? s.nombre + ' recibe domicilios otra vez.' : 'Domicilios pausados en ' + s.nombre + '.');
            avisarCambio();
          },
          activar ? 'Sí, recibir domicilios' : 'Sí, pausar domicilios'
        );
      }

      const cj = e.target.closest('[data-cajon-suc]');
      if (cj) {
        if (!A.exigir('config_sucursales')) return;
        const s = S.getSucursal(Number(cj.dataset.cajonSuc));
        const activar = !s.cajonMonedero;
        return U.confirmar(
          activar
            ? s.nombre + ' tiene cajón monedero: cada vez que la caja reciba efectivo se imprimirá el comprobante de pago ' +
              'y la impresora abrirá el cajón. En el driver de la impresora tiene que estar activado «abrir el cajón al imprimir».'
            : s.nombre + ' ya no usa cajón: al cobrar en efectivo no se imprimirá el comprobante.',
          function () {
            try {
              S.configurarCajon(s.id, activar);
            } catch (err) {
              return U.toast(err.message, 'error');
            }
            U.toast(activar ? 'Cajón monedero activado en ' + s.nombre + '.' : 'Cajón monedero quitado en ' + s.nombre + '.');
            avisarCambio();
          },
          activar ? 'Sí, tiene cajón' : 'Sí, quitarlo'
        );
      }

      /* (75) Bodega por sede */
      const bd = e.target.closest('[data-bodega-suc]');
      if (bd) {
        if (!A.exigir('config_sucursales')) return;
        const s = S.getSucursal(Number(bd.dataset.bodegaSuc));
        const activar = !s.usaBodega;
        return U.confirmar(
          activar
            ? 'Activar la bodega en ' + s.nombre + ': desde ahora cada COMPRA entra a la bodega y no al punto de venta. ' +
              'Para vender, se saca de bodega (Entradas → 📦 Bodega → «Sacar para vender») y sólo eso cuenta en el cierre ' +
              'y en el cruce. El primer día, cuenta la bodega (🔢 Contar bodega): ese es el saldo inicial.'
            : 'Quitar la bodega en ' + s.nombre + ': las compras nuevas vuelven a entrar directo al punto de venta. ' +
              'Lo que ya se registró en bodega se conserva.',
          function () {
            try {
              S.configurarBodega(s.id, activar);
            } catch (err) {
              return U.toast(err.message, 'error');
            }
            U.toast(activar ? 'Bodega activada en ' + s.nombre + '.' : 'Bodega quitada en ' + s.nombre + '.');
            avisarCambio();
          },
          activar ? 'Sí, activar bodega' : 'Sí, quitarla'
        );
      }

      const nf = e.target.closest('[data-numeracion-suc]');
      if (nf) {
        if (!A.exigir('config_sucursales')) return;
        return editarNumeracion(S.getSucursal(Number(nf.dataset.numeracionSuc)));
      }

      const cm = e.target.closest('[data-comanda-suc]');
      if (cm) {
        if (!A.exigir('config_sucursales')) return;
        const s = S.getSucursal(Number(cm.dataset.comandaSuc));
        const activar = !s.comandaImpresa;
        return U.confirmar(
          activar
            ? 'Activar la comanda impresa en ' + s.nombre + ': los pedidos nuevos entran directo a preparación y salen por ' +
              'la impresora de la estación de comandas (Caja → 🍳 Cocina). La cocina ya no los acepta en pantalla; caja ' +
              'marca «Listo» cuando la cocina avisa.'
            : 'Apagar la comanda impresa en ' + s.nombre + ': los pedidos vuelven a esperar a que la cocina los acepte en pantalla.',
          function () {
            try {
              S.configurarComanda(s.id, activar);
            } catch (err) {
              return U.toast(err.message, 'error');
            }
            U.toast(activar ? 'Comanda impresa activada en ' + s.nombre + '.' : 'Comanda impresa apagada en ' + s.nombre + '.');
            avisarCambio();
          },
          activar ? 'Sí, activar' : 'Sí, apagar'
        );
      }

      const ac = e.target.closest('[data-activar-suc]');
      if (ac) {
        if (!A.exigir('config_sucursales')) return;
        const s = S.getSucursal(Number(ac.dataset.activarSuc));
        const cambiar = function () {
          try {
            S.activarSucursal(s.id, s.activa === false);
          } catch (err) {
            return U.toast(err.message, 'error');
          }
          U.toast(
            s.activa === false ? 'Unidad activada.' : 'Unidad desactivada. Su información histórica se conserva.',
            'info'
          );
          avisarCambio();
        };
        if (s.activa === false) return cambiar();
        return U.confirmar(
          '¿Desactivar "' + s.nombre + '"? No se podrán tomar pedidos ni registrar gastos, bases, ' +
            'cierres o entradas en ella. Nada de lo que ya tiene se borra.',
          cambiar,
          'Sí, desactivar'
        );
      }
    });

    $('#listaMetodosPago').addEventListener('change', function (e) {
      if (!A.exigir('config_pagos')) return pintarMetodosPago();

      /* El recargo: cuánto y de qué forma. No pasa por la comprobación de
         «al menos uno activo» de abajo porque no activa ni desactiva
         nada. */
      const val = e.target.closest('[data-recargo]');
      const tipo = e.target.closest('[data-recargo-tipo]');
      if (val || tipo) {
        const id = (val || tipo).dataset.recargo || (val || tipo).dataset.recargoTipo;
        const n = Number(U.$('[data-recargo="' + id + '"]', ctx.raiz).value);
        S.guardarConfig({
          metodosPago: S.getConfig().metodosPago.map((m) =>
            m.id === id
              ? Object.assign({}, m, {
                  recargo: n > 0 ? n : 0,
                  recargoTipo: U.$('[data-recargo-tipo="' + id + '"]', ctx.raiz).value,
                })
              : m
          ),
        });
        U.toast('Recargo actualizado.');
        return avisarCambio();
      }

      const chk = e.target.closest('[data-metodo]');
      if (!chk) return;

      const metodos = S.getConfig().metodosPago.map(function (m) {
        return m.id === chk.dataset.metodo ? Object.assign({}, m, { activo: chk.checked }) : m;
      });
      if (!metodos.some((m) => m.activo)) {
        U.toast('Tiene que quedar al menos un método de pago activo.', 'error');
        return pintarMetodosPago();
      }
      S.guardarConfig({ metodosPago: metodos });
      U.toast('Métodos de pago actualizados.');
      avisarCambio();
    });
  }

  function pintarConfig() {
    const c = S.getConfig();
    const puedeLocal = A.puede('config_local');

    const campo = (id, etiqueta, valor, ayuda, tipo) =>
      '<label class="campo"><span>' + etiqueta + '</span>' +
      '<input class="input" type="' + (tipo || 'text') + '" id="' + id + '" value="' + U.esc(valor == null ? '' : valor) + '"' +
      (puedeLocal ? '' : ' disabled') + '>' +
      (ayuda ? '<span class="mini tenue">' + ayuda + '</span>' : '') + '</label>';

    $('#formConfig').innerHTML =
      '<div class="rejilla-2">' +
      campo('cfgMarca', 'Nombre del restaurante', c.marca) +
      campo('cfgNit', 'NIT', c.pago.nit) +
      campo('cfgWhatsapp', 'WhatsApp del restaurante', c.contacto.whatsapp,
            'Con indicativo de país y sin signos. Ej. 573001112233') +
      campo('cfgTelefono', 'Teléfono fijo', c.contacto.telefono) +
      campo('cfgEmail', 'Correo electrónico', c.contacto.email, '', 'email') +
      campo('cfgDireccion', 'Dirección principal', c.contacto.direccion) +
      campo('cfgHorario', 'Horario general', c.contacto.horarioGeneral) +
      campo('cfgEslogan', 'Eslogan', c.eslogan) +
      '</div>' +

      '<label class="campo"><span>Descripción del restaurante</span>' +
      '<textarea class="textarea" id="cfgDescripcion"' + (puedeLocal ? '' : ' disabled') + '>' +
      U.esc(c.descripcion) + '</textarea></label>' +

      '<h3 class="mt-24" style="font-family:var(--f-cond);font-size:17px;letter-spacing:.08em;text-transform:uppercase">Datos para transferencias</h3>' +
      '<div class="rejilla-2">' +
      campo('cfgNequi', 'Nequi', c.pago.nequi) +
      campo('cfgDaviplata', 'Daviplata', c.pago.daviplata) +
      campo('cfgBreB', 'Llave Bre-B', c.pago.breb) +
      campo('cfgBancolombia', 'Bancolombia', c.pago.bancolombia) +
      campo('cfgTitular', 'Titular de la cuenta', c.pago.titular) +
      '</div>' +

      '<h3 class="mt-24" style="font-family:var(--f-cond);font-size:17px;letter-spacing:.08em;text-transform:uppercase">Operación</h3>' +
      '<div class="rejilla-2">' +
      campo('cfgTiempoMesa', 'Tiempo estimado en mesa', c.tiempos.mesa) +
      campo('cfgTiempoDomicilio', 'Tiempo estimado a domicilio', c.tiempos.domicilio) +
      campo('cfgCorte', 'Hora en que empieza el día siguiente', c.horaCorteOperativa,
            'Para los cierres de madrugada. 6 = lo de antes de las 6 a.m. cuenta al día anterior.', 'number') +
      // Con la base de datos no hay PIN general: cada quien entra con su usuario y su PIN
      (NASCAR.Remoto && NASCAR.Remoto.activo
        ? ''
        : campo('cfgPin', 'PIN general de respaldo', c.pinAdmin,
                'Sirve si se pierden los usuarios. Los usuarios tienen su propio PIN.')) +
      '</div>' +
      '<label class="op" style="cursor:' + (puedeLocal ? 'pointer' : 'default') + '">' +
      '<input type="checkbox" id="cfgMaximos"' + (c.maximosActivos ? ' checked' : '') + (puedeLocal ? '' : ' disabled') + '>' +
      '<div><b>Máximo por producto</b><span>Permite poner en cada producto cuántos se pueden pedir como máximo en un mismo domicilio ' +
      '(Carta › editar producto). En el sitio se vende sin tope.</span></div></label>' +
      '<label class="op" style="cursor:' + (puedeLocal ? 'pointer' : 'default') + '">' +
      '<input type="checkbox" id="cfgEntregaAuto"' + (c.entregaAutomatica ? ' checked' : '') + (puedeLocal ? '' : ' disabled') + '>' +
      '<div><b>Cerrar solos los pedidos de ayer</b><span>Lo que ya se cobró y quedó sin marcar pasa a «Entregado» en la ' +
      'madrugada. Lo que no se ha cobrado no se toca.</span></div></label>';

    $('#btnGuardarConfig').classList.toggle('oculto', !puedeLocal);
    $('#avisoPermisoConfig').innerHTML = puedeLocal
      ? ''
      : '<div class="caja-datos" style="border-color:var(--ambar)"><b class="ambar">Sólo lectura</b>' +
        '<p class="mini tenue" style="margin:4px 0 0">Tu perfil (' + U.esc(A.nombreRol(A.rolActual())) +
        ') puede consultar esta información pero no modificarla.</p></div>';
  }

  function guardarConfigGeneral() {
    if (!A.exigir('config_local')) return;
    const v = (id) => ($('#' + id) || {}).value;

    const wa = String(v('cfgWhatsapp') || '').replace(/\D/g, '');
    if (wa && wa.length < 10)
      return U.toast('El WhatsApp debe incluir el indicativo del país. Ej. 573001112233', 'error');

    S.guardarConfig({
      marca: v('cfgMarca'),
      eslogan: v('cfgEslogan'),
      descripcion: v('cfgDescripcion'),
      pinAdmin: $('#cfgPin') ? v('cfgPin') : S.getConfig().pinAdmin,
      horaCorteOperativa: Number(v('cfgCorte')) || 6,
      contacto: {
        whatsapp: wa,
        telefono: v('cfgTelefono'),
        email: v('cfgEmail'),
        direccion: v('cfgDireccion'),
        horarioGeneral: v('cfgHorario'),
      },
      pago: {
        nit: v('cfgNit'),
        nequi: v('cfgNequi'),
        daviplata: v('cfgDaviplata'),
        breb: v('cfgBreB'),
        bancolombia: v('cfgBancolombia'),
        titular: v('cfgTitular'),
      },
      tiempos: { mesa: v('cfgTiempoMesa'), domicilio: v('cfgTiempoDomicilio') },
    });
    const maximos = $('#cfgMaximos');
    if (maximos && maximos.checked !== !!S.getConfig().maximosActivos) S.configurarMaximos(maximos.checked);
    const auto = $('#cfgEntregaAuto');
    if (auto && auto.checked !== !!S.getConfig().entregaAutomatica) S.configurarEntregaAutomatica(auto.checked);

    U.toast('Configuración guardada. Ya se ve en la página pública.');
    avisarCambio();
  }

  function pintarMetodosPago() {
    const c = S.getConfig();
    const puedeEditar = A.puede('config_pagos');

    $('#listaMetodosPago').innerHTML =
      (c.metodosPago || [])
        .map(function (m) {
          const valor = Number(m.recargo) || 0;
          const esPct = m.recargoTipo === 'porcentaje';
          return (
            '<label class="op" style="cursor:' + (puedeEditar ? 'pointer' : 'default') + '">' +
            '<input type="checkbox" data-metodo="' + m.id + '"' + (m.activo ? ' checked' : '') +
            (puedeEditar ? '' : ' disabled') + '>' +
            '<div><b>' + U.esc(m.nombre) + '</b><span>' + U.esc(m.descripcion || '') + '</span>' +

            /* El recargo: lo que se le cobra al cliente POR PAGAR ASÍ.
               Va dentro de la misma fila del método porque es una
               propiedad suya, no una configuración aparte. */
            '<span class="metodo-recargo' + (puedeEditar ? '' : ' oculto') + '">' +
            '<span class="metodo-recargo__et">Recargo al cliente</span>' +
            '<input class="input input--xs" type="number" min="0" step="any" ' +
            'data-recargo="' + U.esc(m.id) + '" value="' + valor + '">' +
            '<select class="select select--xs" data-recargo-tipo="' + U.esc(m.id) + '">' +
            '<option value="fijo"' + (esPct ? '' : ' selected') + '>$ fijos</option>' +
            '<option value="porcentaje"' + (esPct ? ' selected' : '') + '>% del total</option>' +
            '</select></span>' +

            '</div></label>'
          );
        })
        .join('') +
      (puedeEditar
        ? '<p class="mini tenue">Lo que desactives aquí deja de ofrecerse al cliente en el pedido a domicilio.<br>' +
          'El <b>recargo</b> se le suma al total del pedido, como el domicilio, y el cliente lo ve ' +
          'antes de confirmar. En <b>0</b> no se cobra nada. El porcentaje se calcula sobre ' +
          'subtotal + domicilio, que es todo lo que pasa por ese método.</p>'
        : '<p class="mini ambar">Sólo el rol Admin puede cambiar los métodos de pago.</p>');
  }

  /* ---- Módulos contratados (sólo lectura) ----

     El administrador ve qué incluye su plan, pero no lo cambia: los
     módulos los habilita el SuperAdmin. Por eso aquí no hay ni un
     control editable, y store.guardarEmpresa() descarta el campo
     `modulos` aunque alguien lo mande a mano. */
  function pintarModulos() {
    const empresa = S.getEmpresaActual();
    const activos = S.getModulos();

    $('#listaModulos').innerHTML =
      '<div class="caja mb-16">' +
      '<h3>Plan de ' + U.esc(empresa ? empresa.nombre : 'la empresa') + '</h3>' +
      '<p class="mini tenue">Los módulos se contratan con el proveedor del sistema. ' +
      'Desde aquí sólo se consultan.</p></div>' +
      S.catalogoModulos()
        .map(function (m) {
          const on = activos[m.id] !== false;
          return (
            '<div class="caja mb-16"' + (on ? '' : ' style="opacity:.55"') + '>' +
            '<div class="fila fila--entre mb-8">' +
            '<h3 style="margin:0">' + m.icono + ' ' + U.esc(m.nombre) + '</h3>' +
            '<span class="badge badge--' + (on ? 'verde' : 'linea') + '">' +
            (on ? 'Incluido' : 'No incluido') + '</span></div>' +
            '<p class="mini tenue">' + U.esc(m.descripcion) +
            (m.obligatorio ? ' Siempre incluido.' : '') + '</p>' +
            '<div class="fila mt-8" style="gap:6px;flex-wrap:wrap">' +
            m.incluye
              .map((x) => '<span class="badge badge--linea">' + U.esc(x) + '</span>')
              .join('') +
            '</div></div>'
          );
        })
        .join('');
  }

  /* =================================================================
     🏪  UNIDADES / LOCALES
     ================================================================= */
  function cifrasUnidad(idU) {
    /* Con la base de datos, stock, gastos y cierres todavía no se leen de
       ella: sus datos locales no son los de la base, así que no se cuentan. */
    const pendiente = (permiso) => NASCAR.Remoto && !NASCAR.Remoto.permisoDisponible(permiso);
    return {
      carta: S.getCarta({ todas: true, sucursalId: idU }).length,
      categorias: S.getCategorias({ todas: true, sucursalId: idU }).length,
      stock: pendiente('stock') ? '—' : S.getStock({ todos: true, sucursalId: idU }).length,
      pedidos: S.getPedidos({ sucursalId: idU }).length,
      gastos: pendiente('gastos') ? '—' : S.getGastos({ sucursalId: idU }).length,
      cierres: pendiente('cierres') ? '—' : S.getCierres({ sucursalId: idU }).length,
    };
  }

  function logoUnidad(s, clase) {
    const tipo = S.getTipoNegocio(s.tipoNegocio);
    return s.branding && s.branding.logo
      ? '<img class="unidad__logo' + (clase ? ' ' + clase : '') + '" src="' + s.branding.logo + '" alt="">'
      : '<span class="unidad__logo unidad__logo--icono' + (clase ? ' ' + clase : '') + '" aria-hidden="true">' +
          tipo.icono + '</span>';
  }

  function pintarSucursalesAdmin() {
    const lista = S.getSucursales({ todas: true });
    const puedeEditar = A.puede('config_sucursales');
    const actual = S.unidadActivaId();
    const atado = !!A.sucursalDelUsuario();
    const empresa = S.getEmpresaActual();

    $('#btnNuevaSucursal').classList.toggle('oculto', !puedeEditar);
    const resumen = $('#resumenUnidades');
    if (resumen)
      resumen.innerHTML =
        '<span class="mini tenue">' + U.esc(empresa ? empresa.nombre : '') + ' · ' +
        lista.filter((s) => s.activa !== false).length + ' activas de ' + lista.length + '</span>';

    $('#listaSucursalesAdmin').innerHTML = lista
      .map(function (s) {
        const tipo = S.getTipoNegocio(s.tipoNegocio);
        const inactiva = s.activa === false;
        const esActual = Number(s.id) === Number(actual);
        const n = cifrasUnidad(s.id);
        const contacto = [s.telefono, s.whatsapp].filter(Boolean).join(' · ');

        return (
          '<article class="unidad' + (inactiva ? ' is-inactiva' : '') + (esActual ? ' is-actual' : '') + '"' +
          (s.branding.color ? ' style="--unidad-color:' + s.branding.color + '"' : '') + '>' +
          '<header class="unidad__cab">' +
          logoUnidad(s) +
          '<div class="unidad__titulo"><h3>' + U.esc(s.nombre) + '</h3>' +
          '<span class="unidad__tipo">' + tipo.icono + ' ' + U.esc(tipo.nombre) + '</span></div>' +
          (inactiva
            ? '<span class="badge badge--gris">INACTIVA</span>'
            : '<span class="badge badge--verde">ACTIVA</span>') +
          '</header>' +
          (esActual ? '<div class="unidad__actual">● Unidad en la que estás trabajando</div>' : '') +
          '<div class="unidad__datos">' +
          '<div class="dato"><span class="dato__ico">📍</span><span>' +
          (s.direccion ? U.esc(s.direccion) + (s.ciudad ? ' · ' + U.esc(s.ciudad) : '') : '<span class="tenue">Sin dirección</span>') +
          '</span></div>' +
          '<div class="dato"><span class="dato__ico">📞</span><span>' +
          (contacto ? U.esc(contacto) : '<span class="tenue">Sin contacto</span>') + '</span></div>' +
          '<div class="dato"><span class="dato__ico">🖨</span><span>Comanda impresa: ' +
          (s.comandaImpresa
            ? '<b class="verde">activa</b> <span class="mini tenue">(la cocina no toca el sistema; caja marca «Listo»)</span>'
            : '<span class="tenue">apagada</span>') + '</span></div>' +
          '<div class="dato"><span class="dato__ico">💵</span><span>Cajón monedero: ' +
          (s.cajonMonedero
            ? '<b class="verde">activo</b> <span class="mini tenue">(al cobrar en efectivo sale el comprobante y se abre el cajón)</span>'
            : '<span class="tenue">no tiene</span>') + '</span></div>' +
          '<div class="dato"><span class="dato__ico">📦</span><span>Bodega: ' +
          (s.usaBodega
            ? '<b class="verde">activa</b> <span class="mini tenue">(las compras entran a bodega; el cruce cuenta lo que se saca)</span>'
            : '<span class="tenue">no usa</span>') + '</span></div>' +
          '<div class="dato"><span class="dato__ico">🧾</span><span>Numeración de facturas: ' +
          (s.prefijoFactura
            ? '<b class="verde">propia</b> <span class="mini tenue">(' + U.esc(s.prefijoFactura) + '-00001, ' +
              U.esc(s.prefijoFactura) + '-00002…)</span>'
            : '<span class="tenue">la de la empresa</span>') + '</span></div>' +
          '<div class="dato"><span class="dato__ico">🛵</span><span>Domicilios en línea: ' +
          (S.recibeDomicilios(s)
            ? '<b class="verde">recibiendo</b>'
            : '<b class="ambar">pausados</b> <span class="mini tenue">(la página sólo ofrece recoger; el personal sí puede tomar domicilios)</span>') +
          '</span></div>' +
          /* El enlace de domicilios de ESTA sede: el portal abre sólo con
             ella y no deja cambiarse a otra. Es el que se le da al cliente. */
          (inactiva
            ? ''
            : '<div class="dato"><span class="dato__ico">🔗</span><span>Enlace de domicilios: ' +
              '<a href="' + U.esc(enlaceSede(s.id)) + '" target="_blank" rel="noopener" class="mini">' +
              U.esc(enlaceSede(s.id).replace(/^https?:\/\//, '')) + '</a> ' +
              '<button class="btn btn--fantasma btn--xs" data-enlace-suc="' + s.id + '">Copiar</button></span></div>') +
          '</div>' +
          '<div class="unidad__cifras">' +
          '<div class="unidad__cifra"><b>' + n.carta + '</b><span>en carta</span></div>' +
          '<div class="unidad__cifra"><b>' + n.stock + '</b><span>en stock</span></div>' +
          '<div class="unidad__cifra"><b>' + n.pedidos + '</b><span>pedidos</span></div>' +
          '</div>' +
          '<footer class="unidad__acciones">' +
          '<button class="btn btn--fantasma btn--xs" data-ver-unidad="' + s.id + '">Consultar</button>' +
          (puedeEditar
            ? '<button class="btn btn--fantasma btn--xs" data-editar-suc="' + s.id + '">Editar</button>' +
              '<button class="btn btn--fantasma btn--xs" data-barrios-suc="' + s.id + '">🛵 Barrios (' + (s.zonas || []).length + ')</button>' +
              '<button class="btn btn--fantasma btn--xs" data-activar-suc="' + s.id + '">' +
              (inactiva ? 'Activar' : 'Desactivar') + '</button>' +
              '<button class="btn btn--fantasma btn--xs" data-comanda-suc="' + s.id + '">🖨 ' +
              (s.comandaImpresa ? 'Apagar comanda' : 'Activar comanda') + '</button>' +
              '<button class="btn btn--fantasma btn--xs" data-cajon-suc="' + s.id + '">💵 ' +
              (s.cajonMonedero ? 'Quitar cajón' : 'Tiene cajón') + '</button>' +
              '<button class="btn btn--fantasma btn--xs" data-numeracion-suc="' + s.id + '">🧾 Numeración</button>' +
              '<button class="btn btn--fantasma btn--xs" data-bodega-suc="' + s.id + '">📦 ' +
              (s.usaBodega ? 'Quitar bodega' : 'Usar bodega') + '</button>' +
              (inactiva
                ? ''
                : '<button class="btn btn--fantasma btn--xs" data-domicilio-suc="' + s.id + '">🛵 ' +
                  (S.recibeDomicilios(s) ? 'Pausar domicilios' : 'Recibir domicilios') + '</button>')
            : '') +
          (!inactiva && !esActual && !atado
            ? '<button class="btn btn--rojo btn--xs" data-usar-unidad="' + s.id + '">Trabajar aquí</button>'
            : '') +
          '</footer>' +
          '</article>'
        );
      })
      .join('');
  }

  /* El enlace del portal de UNA sede: /taseca/<empresa>/sede/<id> (o
     <subdominio>/sede/<id>). Con él el cliente sólo puede pedirle a ella. */
  /* Numeración de facturas de la sede (migración 62). Con prefijo, la sede
     lleva su propia cuenta (S2-00001, S2-00002…); vacío, sigue la de la
     empresa. Lo ya facturado no cambia de número. */
  function editarNumeracion(s) {
    if (!s) return;
    const sugerido = s.prefijoFactura || '';
    const m = U.modal({
      titulo: '🧾 Numeración de ' + s.nombre,
      ancho: 460,
      contenido:
        '<p class="mini" style="margin:0 0 12px">Con un prefijo, esta sede factura con su propia cuenta: ' +
        '<b>S2-00001</b>, <b>S2-00002</b>… Sin prefijo, sigue la numeración de la empresa. ' +
        'Lo ya facturado conserva su número.</p>' +
        '<label class="campo"><span>Prefijo (1 a 4 letras o números)</span>' +
        '<input class="input" id="nPrefijo" maxlength="4" autocomplete="off" autocapitalize="characters" ' +
        'style="text-transform:uppercase" placeholder="Ej. S2 · vacío = la de la empresa" value="' + U.esc(sugerido) + '"></label>' +
        '<p class="mini tenue" id="nEjemplo" style="margin:-6px 0 16px"></p>' +
        '<div class="fila fila--fin">' +
        '<button class="btn btn--fantasma" id="nNo">Cancelar</button>' +
        '<button class="btn btn--rojo" id="nSi">Guardar</button></div>',
    });
    const campo = U.$('#nPrefijo', m.raiz);
    const ejemplo = U.$('#nEjemplo', m.raiz);
    function limpio() {
      return campo.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    }
    function pintar() {
      const p = limpio();
      ejemplo.textContent = p
        ? 'Las facturas de esta sede saldrán así: ' + p + '-00001, ' + p + '-00002…'
        : 'Sigue la numeración de la empresa (00001, 00002…).';
    }
    campo.addEventListener('input', pintar);
    pintar();
    U.$('#nNo', m.raiz).onclick = m.cerrar;
    U.$('#nSi', m.raiz).onclick = function () {
      const p = limpio();
      if (p === (s.prefijoFactura || '')) return m.cerrar();
      try {
        S.configurarPrefijoFactura(s.id, p);
      } catch (err) {
        return U.toast(err.message, 'error');
      }
      m.cerrar();
      U.toast(p ? s.nombre + ' factura ahora con su propia numeración (' + p + '-…).'
                : s.nombre + ' vuelve a la numeración de la empresa.');
      avisarCambio();
    };
  }

  function enlaceSede(idU) {
    // (Con varias sedes, el enlace general sólo pregunta la sede y lleva aquí)
    const base = (NASCAR.rutaDe ? NASCAR.rutaDe('publico') : '/').replace(/\/+$/, '');
    return location.origin + base + '/sede/' + idU;
  }

  function copiarEnlaceSede(idU) {
    const url = enlaceSede(idU);
    const listo = () => U.toast('Enlace copiado. Compártelo con los clientes de esa sede.');
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(url).then(listo, () => mostrarEnlace(url));
      }
    } catch (e) {
      /* sin portapapeles: se muestra para copiarlo a mano */
    }
    mostrarEnlace(url);
  }

  function mostrarEnlace(url) {
    const m = U.modal({
      titulo: 'Enlace de domicilios',
      ancho: 480,
      contenido: '<input class="input" readonly value="' + U.esc(url) + '" id="enlaceSedeTxt">' +
        '<p class="mini tenue">Cópialo y compártelo con los clientes de esa sede.</p>' +
        '<div class="fila fila--fin"><button class="btn btn--fantasma" data-cerrar>Cerrar</button></div>',
    });
    const inp = U.$('#enlaceSedeTxt', m.raiz);
    inp.focus();
    inp.select();
    U.$('[data-cerrar]', m.raiz).onclick = m.cerrar;
  }

  /* Ficha de consulta: todo lo de la unidad en un vistazo. No edita. */
  function verUnidad(idU) {
    const s = S.getSucursal(idU);
    if (!s) return;
    const tipo = S.getTipoNegocio(s.tipoNegocio);
    const n = cifrasUnidad(s.id);
    const linea = (k, v) => '<div class="linea"><span class="tenue">' + k + '</span><b>' + v + '</b></div>';

    const m = U.modal({
      titulo: s.nombre,
      ancho: 560,
      contenido:
        '<div class="unidad__cab mb-16">' + logoUnidad(s) +
        '<div class="unidad__titulo"><h3>' + U.esc(s.nombre) + '</h3>' +
        '<span class="unidad__tipo">' + tipo.icono + ' ' + U.esc(tipo.nombre) + '</span></div>' +
        (s.activa === false ? '<span class="badge badge--gris">INACTIVA</span>' : '<span class="badge badge--verde">ACTIVA</span>') +
        '</div>' +
        '<div class="caja-datos">' +
        linea('Nombre corto', U.esc(s.corto || '—')) +
        linea('Dirección', U.esc([s.direccion, s.ciudad].filter(Boolean).join(' · ') || '—')) +
        linea('Teléfono', U.esc(s.telefono || '—')) +
        linea('WhatsApp', U.esc(s.whatsapp || 'Usa el de la empresa')) +
        linea('Horario', U.esc(s.horario || '—')) +
        linea('Mesas', String(s.mesas || 0)) +
        linea('Barrios de domicilio', String((s.zonas || []).length)) +
        linea('Identidad', s.branding.logo || s.branding.color ? 'Propia' : 'La de la empresa') +
        linea('Creada', s.creado ? U.esc(s.creado.slice(0, 10)) : 'Antes de las unidades') +
        '</div>' +
        '<h4 class="mini tenue mt-16">Su operación</h4>' +
        '<div class="unidad__cifras unidad__cifras--6">' +
        [['carta', 'en carta'], ['categorias', 'categorías'], ['stock', 'en stock'],
         ['pedidos', 'pedidos'], ['gastos', 'gastos'], ['cierres', 'cierres']]
          .map((c) => '<div class="unidad__cifra"><b>' + n[c[0]] + '</b><span>' + c[1] + '</span></div>')
          .join('') +
        '</div>' +
        '<div class="fila fila--fin mt-16"><button class="btn btn--fantasma" data-cerrar-ficha>Cerrar</button></div>',
    });
    U.$('[data-cerrar-ficha]', m.raiz).onclick = m.cerrar;
  }

  /* Barrios de domicilio de una sede, en su propia ventana: en el celular
     el nombre se lee completo, se busca, el precio se toca ahí mismo y se
     le puede cambiar a varios de una vez.

     Trabaja sobre una copia; `alGuardar(zonas)` la recibe al guardar. */
  function editarBarrios(nombreSede, zonasActuales, alGuardar) {
    const plano = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
    const limpio = (t) => String(t || '').replace(/\s+/g, ' ').trim();
    let clave = 0;
    const zonas = (zonasActuales || []).map((z) => ({ k: ++clave, nombre: z.nombre, costo: Number(z.costo) || 0 }));
    const ordenar = () => zonas.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es', { sensitivity: 'base' }));
    ordenar();
    const firma = () => JSON.stringify(zonas.map((z) => [z.nombre, z.costo]));
    const inicial = firma();
    let abierta = 0; // el barrio que se está renombrando
    let filtroCosto = null;

    const m = U.modal({
      titulo: '🛵 Barrios de ' + nombreSede,
      ancho: 620,
      contenido:
        '<div class="zb-arriba">' +
        '<input class="input" id="zbBuscar" placeholder="🔎 Buscar barrio" autocomplete="off" spellcheck="false">' +
        '<button type="button" class="btn btn--azul" id="zbNuevo">+ Agregar</button></div>' +
        '<form class="zb-alta oculto" id="zbAlta">' +
        '<input class="input" id="zbAltaNombre" placeholder="Nombre del barrio" maxlength="80" autocomplete="off">' +
        '<div class="zb-alta__fila"><input class="input" id="zbAltaCosto" inputmode="numeric" placeholder="Precio del domicilio" autocomplete="off">' +
        '<button class="btn btn--rojo">Agregar</button></div></form>' +
        '<div class="zb-precios" id="zbPrecios"></div>' +
        '<form class="zb-varios" id="zbVarios">' +
        '<span class="mini" id="zbCuenta"></span>' +
        '<input class="input zb-precio" id="zbVariosCosto" inputmode="numeric" placeholder="Precio" aria-label="Precio para los barrios de la lista" autocomplete="off">' +
        '<button class="btn btn--fantasma btn--xs">Aplicar</button></form>' +
        '<div class="zb-lista" id="zbLista"></div>' +
        '<div class="zb-pie"><span class="mini ambar" id="zbCambios"></span>' +
        '<button type="button" class="btn btn--fantasma" id="zbNo">Cancelar</button>' +
        '<button type="button" class="btn btn--rojo" id="zbSi">Guardar</button></div>',
    });
    const $m = (sel) => U.$(sel, m.raiz);
    // Guardar siempre a la mano: el pie va fuera de lo que se desplaza
    $m('.modal').appendChild($m('.zb-pie'));

    function visibles() {
      const q = plano($m('#zbBuscar').value);
      return zonas.filter((z) => (filtroCosto === null || z.costo === filtroCosto) && (!q || plano(z.nombre).indexOf(q) >= 0));
    }
    function pintarCambios() {
      $m('#zbCambios').textContent = firma() === inicial ? '' : 'Cambios sin guardar';
    }
    function pintarPrecios() {
      const cuenta = {};
      zonas.forEach((z) => (cuenta[z.costo] = (cuenta[z.costo] || 0) + 1));
      if (filtroCosto !== null && !cuenta[filtroCosto]) filtroCosto = null;
      const precios = Object.keys(cuenta).map(Number).sort((a, b) => a - b);
      $m('#zbPrecios').innerHTML = precios.length < 2
        ? ''
        : '<button type="button" class="zb-chip' + (filtroCosto === null ? ' is-activo' : '') + '" data-zb-filtro="">Todos ' + zonas.length + '</button>' +
          precios
            .map((p) => '<button type="button" class="zb-chip' + (filtroCosto === p ? ' is-activo' : '') + '" data-zb-filtro="' + p + '">' +
              U.money(p) + ' <i>(' + cuenta[p] + ')</i></button>')
            .join('');
    }
    function fila(z) {
      return (
        '<div class="zb-fila" data-zb="' + z.k + '">' +
        (z.k === abierta
          ? '<input class="input zb-nombre" data-zb-nombre maxlength="80" aria-label="Nombre del barrio" value="' + U.esc(z.nombre) + '">' +
            '<button type="button" class="btn btn--rojo btn--xs" data-zb-listo>Listo</button>' +
            '<button type="button" class="btn btn--fantasma btn--xs zb-quitar" data-zb-quitar>Quitar barrio</button>'
          : '<button type="button" class="zb-texto" data-zb-abrir><span>' + U.esc(z.nombre) + '</span><i aria-label="Cambiar nombre o quitar">✏️</i></button>' +
            '<label class="zb-costo"><span>$</span><input class="input zb-precio" data-zb-costo inputmode="numeric" autocomplete="off" ' +
            'aria-label="Precio a ' + U.esc(z.nombre) + '" value="' + U.esc(U.conMiles(z.costo)) + '"></label>') +
        '</div>'
      );
    }
    function pintarLista() {
      const v = visibles();
      $m('#zbLista').innerHTML = v.length
        ? v.map(fila).join('')
        : '<p class="mini tenue zb-nada">' + (zonas.length ? 'Ningún barrio coincide.' : 'Esta sede todavía no tiene barrios.') + '</p>';
      $m('#zbCuenta').textContent = 'Poner los ' + v.length + ' a:';
      $m('#zbVarios').classList.toggle('oculto', v.length < 2);
    }
    function pintar() {
      pintarPrecios();
      pintarLista();
      pintarCambios();
    }
    const repetido = (nombre, k) => zonas.some((z) => z.k !== k && plano(z.nombre) === plano(nombre));

    /* Cierra el barrio que se está renombrando. false = el nombre no vale. */
    function cerrarNombre() {
      const campo = abierta ? $m('[data-zb-nombre]') : null;
      if (campo) {
        const nombre = limpio(campo.value);
        if (nombre.length < 2) return U.toast('Escribe el nombre del barrio.', 'error'), false;
        if (repetido(nombre, abierta)) return U.toast('«' + nombre + '» ya está en la lista.', 'error'), false;
        zonas.find((z) => z.k === abierta).nombre = nombre;
        ordenar();
      }
      abierta = 0;
      return true;
    }

    m.raiz.addEventListener('click', function (e) {
      const f = e.target.closest('[data-zb-filtro]');
      if (f) {
        if (!cerrarNombre()) return;
        filtroCosto = f.dataset.zbFiltro === '' ? null : Number(f.dataset.zbFiltro);
        return pintar();
      }
      const caja = e.target.closest('[data-zb]');
      if (!caja) return;
      const k = Number(caja.dataset.zb);
      if (e.target.closest('[data-zb-abrir]')) {
        if (!cerrarNombre()) return;
        abierta = k;
        pintar();
        const campo = $m('[data-zb-nombre]');
        if (campo) campo.focus();
      } else if (e.target.closest('[data-zb-listo]')) {
        if (cerrarNombre()) pintar();
      } else if (e.target.closest('[data-zb-quitar]')) {
        const i = zonas.findIndex((z) => z.k === k);
        const nombre = zonas[i].nombre;
        zonas.splice(i, 1);
        abierta = 0;
        pintar();
        U.toast(nombre + ' sale de la lista cuando guardes.');
      }
    });
    m.raiz.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      if (e.target.matches('[data-zb-nombre]')) {
        e.preventDefault();
        if (cerrarNombre()) pintar();
      } else if (e.target.matches('[data-zb-costo]')) {
        e.preventDefault();
        e.target.blur();
      }
    });
    // Al tocar un precio queda seleccionado: se escribe encima, sin borrar
    m.raiz.addEventListener('focusin', function (e) {
      if (e.target.matches('.zb-precio')) e.target.select();
    });
    m.raiz.addEventListener('input', function (e) {
      if (!e.target.matches('[data-zb-costo]')) return;
      const costo = U.montoEscrito(e.target.value);
      if (costo === null) return; // vacío no es gratis: al salir vuelve el que tenía
      zonas.find((x) => x.k === Number(e.target.closest('[data-zb]').dataset.zb)).costo = costo;
      pintarCambios();
    });
    m.raiz.addEventListener('focusout', function (e) {
      if (!e.target.matches('[data-zb-costo]')) return;
      const z = zonas.find((x) => x.k === Number(e.target.closest('[data-zb]').dataset.zb));
      if (z) e.target.value = U.conMiles(z.costo);
      /* Sólo los botones de precio: repintar la lista le quitaría el barrio
         de debajo del dedo a quien está filtrando por precio. */
      if (filtroCosto === null) pintarPrecios();
    });
    $m('#zbBuscar').addEventListener('input', function () {
      if (cerrarNombre()) pintarLista();
    });

    $m('#zbNuevo').onclick = function () {
      const oculto = $m('#zbAlta').classList.toggle('oculto');
      if (oculto) return;
      if (!$m('#zbAltaNombre').value) $m('#zbAltaNombre').value = limpio($m('#zbBuscar').value);
      $m('#zbAltaNombre').focus();
    };
    $m('#zbAlta').onsubmit = function (e) {
      e.preventDefault();
      if (!cerrarNombre()) return;
      const nombre = limpio($m('#zbAltaNombre').value);
      const costo = U.montoEscrito($m('#zbAltaCosto').value);
      if (nombre.length < 2) return U.toast('Escribe el nombre del barrio.', 'error');
      if (repetido(nombre, 0)) return U.toast('«' + nombre + '» ya está en la lista.', 'error');
      if (costo === null) return U.toast('Escribe el precio del domicilio (0 si es gratis).', 'error');
      zonas.push({ k: ++clave, nombre: nombre, costo: costo });
      ordenar();
      $m('#zbAltaNombre').value = '';
      $m('#zbAltaCosto').value = '';
      $m('#zbBuscar').value = '';
      filtroCosto = null;
      pintar();
      $m('#zbAltaNombre').focus();
      U.toast(nombre + ' agregado.');
    };
    $m('#zbVarios').onsubmit = function (e) {
      e.preventDefault();
      if (!cerrarNombre()) return;
      const costo = U.montoEscrito($m('#zbVariosCosto').value);
      if (costo === null) return U.toast('Escribe el precio.', 'error');
      const v = visibles();
      U.confirmar(
        'El domicilio pasa a ' + U.money(costo) + ' en ' +
          (v.length === zonas.length ? 'los ' + v.length + ' barrios de la sede.' : 'los ' + v.length + ' barrios que ves en la lista.'),
        function () {
          v.forEach((z) => (z.costo = costo));
          $m('#zbVariosCosto').value = '';
          if (filtroCosto !== null) filtroCosto = costo;
          pintar();
        },
        'Sí, cambiar'
      );
    };

    /* «Cancelar» y la X avisan si hay cambios: en el celular la X queda
       cerca del buscador y un toque de más perdía todo lo escrito. */
    function salir() {
      if (firma() === inicial) return m.cerrar();
      U.confirmar('Hay cambios en los barrios sin guardar. ¿Salir sin guardarlos?', m.cerrar, 'Salir sin guardar');
    }
    $m('#zbNo').onclick = salir;
    m.raiz.addEventListener('click', function (e) {
      if (!e.target.closest('.modal__x')) return;
      e.stopPropagation();
      salir();
    }, true);
    $m('#zbSi').onclick = function () {
      if (!cerrarNombre()) return;
      if (firma() === inicial) return m.cerrar();
      try {
        alGuardar(zonas.map((z) => ({ nombre: z.nombre, costo: z.costo, min: 0 }))); // (71) el mínimo es de la sede
      } catch (err) {
        pintar();
        return U.toast(err.message, 'error');
      }
      m.cerrar();
    };
    pintar();
  }

  /* Los barrios de una sede que ya existe se guardan solos. */
  function editarBarriosDeSede(idU, alTerminar) {
    if (!A.exigir('config_sucursales')) return;
    const s = S.getSucursal(idU);
    if (!s) return;
    editarBarrios(s.corto || s.nombre, s.zonas, function (zonas) {
      S.guardarSucursal({ id: s.id, zonas: zonas });
      U.toast('Barrios de ' + s.nombre + ' guardados.');
      if (alTerminar) alTerminar(zonas);
      avisarCambio();
    });
  }

  /* Alta rápida: nombre, tipo, estado, dirección, contacto y logo. Lo
     demás —nombre corto, horario, mesas, zonas…— queda en «Configuración
     avanzada», plegado, para no convertir el alta en un formulario enorme. */
  function editarSucursal(sucursalId) {
    if (!A.exigir('config_sucursales')) return;
    const s = sucursalId
      ? S.getSucursal(sucursalId)
      : { id: '', nombre: '', corto: '', tipoNegocio: NASCAR.TIPO_NEGOCIO_DEFECTO || 'restaurante',
          direccion: '', ciudad: '', telefono: '', whatsapp: '', horario: '', mapa: '', mesas: 10,
          color: 'azul', zonas: [], activa: true, branding: { logo: '', color: '' } };
    let logo = (s.branding && s.branding.logo) || '';

    let zonas = (s.zonas || []).slice();

    /* (65) Métodos de pago de la sede: los que la empresa tiene activos,
       cada uno se puede apagar aquí y tener su propia cuenta. Vacío = lo
       de la empresa. */
    const CON_CUENTA = { nequi: 'Número Nequi', daviplata: 'Número Daviplata', breb: 'Llave Bre-B', transferencia: 'Cuenta bancaria' };
    const pagoEmpresa = S.getConfig().pago || {};
    const metodosEmpresa = (S.getConfig().metodosPago || []).filter((x) => x.activo);
    const propioDe = (id) => (s.metodosPago || []).find((x) => x.id === id) || {};
    const filaMetodo = function (mp) {
      const p = propioDe(mp.id);
      const deEmpresa = S.cuentaDeSede(null, mp.id);
      return '<div class="caja-datos" data-mp="' + U.esc(mp.id) + '" style="margin:0 0 8px;padding:10px 12px">' +
        '<label class="fila" style="gap:8px;cursor:pointer"><input type="checkbox" data-mp-activo' +
        (p.activo === false ? '' : ' checked') + '> <b>' + U.esc(mp.nombre) + '</b>' +
        '<span class="mini tenue">se ofrece en esta sede</span></label>' +
        (CON_CUENTA[mp.id]
          ? '<div class="rejilla-2" style="margin-top:8px">' +
            '<label class="campo" style="margin:0"><span>' + CON_CUENTA[mp.id] + '</span>' +
            '<input class="input" data-mp-cuenta value="' + U.esc(p.cuenta || '') + '" placeholder="' +
            U.esc(deEmpresa.numero ? 'La de la empresa: ' + deEmpresa.numero : 'Sin cuenta') + '"></label>' +
            '<label class="campo" style="margin:0"><span>Titular</span>' +
            '<input class="input" data-mp-titular value="' + U.esc(p.titular || '') + '" placeholder="' +
            U.esc(pagoEmpresa.titular ? 'El de la empresa: ' + pagoEmpresa.titular : 'A nombre de quién está') + '"></label>' +
            '</div>'
          : '') +
        '</div>';
    };

    const m = U.modal({
      titulo: sucursalId ? 'Editar unidad' : 'Nueva unidad / local',
      ancho: 620,
      contenido:
        '<label class="campo"><span>Nombre del local <i class="req">*</i></span>' +
        '<input class="input" id="scNombre" value="' + U.esc(s.nombre) + '" placeholder="Ej. COMIC\'ENDO AREPA"></label>' +

        '<div class="rejilla-2">' +
        '<label class="campo"><span>Tipo de negocio <i class="req">*</i></span>' +
        '<select class="select" id="scTipo">' +
        (NASCAR.TIPOS_NEGOCIO || [])
          .map((x) => '<option value="' + x.id + '"' + (x.id === s.tipoNegocio ? ' selected' : '') + '>' +
            x.icono + ' ' + U.esc(x.nombre) + '</option>')
          .join('') +
        '</select></label>' +
        '<label class="campo"><span>Estado</span>' +
        '<select class="select" id="scEstado">' +
        '<option value="activa"' + (s.activa !== false ? ' selected' : '') + '>Activa</option>' +
        '<option value="inactiva"' + (s.activa === false ? ' selected' : '') + '>Inactiva</option>' +
        '</select></label>' +
        '<label class="campo"><span>Dirección</span>' +
        '<input class="input" id="scDireccion" value="' + U.esc(s.direccion) + '"></label>' +
        '<label class="campo"><span>Teléfono</span>' +
        '<input class="input" id="scTelefono" value="' + U.esc(s.telefono) + '"></label>' +
        '<label class="campo"><span>WhatsApp</span>' +
        '<input class="input" id="scWhatsapp" value="' + U.esc(s.whatsapp || '') + '" placeholder="573001112233"></label>' +
        '<div class="campo"><span>Logo (opcional)</span>' +
        '<div class="unidad-logo-campo">' +
        '<span id="scLogoVista"></span>' +
        '<label class="btn btn--fantasma btn--xs" style="cursor:pointer">Subir logo' +
        '<input type="file" id="scLogo" accept="image/png,image/jpeg,image/webp" class="oculto"></label>' +
        '<button type="button" class="btn btn--fantasma btn--xs" id="scQuitarLogo">Quitar</button>' +
        '</div></div>' +
        '</div>' +
        '<p class="mini tenue" style="margin-top:-4px">Sin logo ni color propio, la unidad se ve con la identidad de la empresa.</p>' +

        '<details class="unidad-avanzada"' + (sucursalId ? ' open' : '') + '>' +
        '<summary>Configuración avanzada (opcional)</summary>' +
        '<div class="rejilla-2">' +
        '<label class="campo"><span>Nombre corto</span>' +
        '<input class="input" id="scCorto" value="' + U.esc(s.corto) + '" placeholder="Se genera solo si lo dejas vacío"></label>' +
        '<label class="campo"><span>Ciudad</span>' +
        '<input class="input" id="scCiudad" value="' + U.esc(s.ciudad || '') + '"></label>' +
        '<label class="campo"><span>Número de mesas</span>' +
        '<input class="input" type="number" min="0" max="200" id="scMesas" value="' + Number(s.mesas || 0) + '"></label>' +
        '<label class="campo"><span>Color propio de la unidad</span>' +
        '<input class="input mono" id="scMarcaColor" value="' + U.esc(s.branding.color || '') + '" placeholder="#RRGGBB (opcional)"></label>' +
        '<label class="campo"><span>Color de acento en la página pública</span>' +
        '<select class="select" id="scColor">' +
        [['azul', 'Azul'], ['rojo', 'Rojo']]
          .map(([v, x]) => '<option value="' + v + '"' + (v === s.color ? ' selected' : '') + '>' + x + '</option>')
          .join('') +
        '</select></label>' +
        '<label class="campo"><span>Horario</span>' +
        '<input class="input" id="scHorario" value="' + U.esc(s.horario) + '" placeholder="Lunes a Domingo · 11:00 a.m. – 10:00 p.m."></label>' +
        '</div>' +
        '<label class="campo"><span>Enlace del mapa</span>' +
        '<input class="input" id="scMapa" value="' + U.esc(s.mapa || '') + '" placeholder="https://maps.google.com/?q=…"></label>' +
        '<label class="campo"><span>Pedido mínimo a domicilio</span>' +
        '<input class="input" type="number" min="0" step="1000" id="scMinimo" value="' + (Number(s.pedidoMinimo) || 0) + '">' +
        '<span class="mini tenue">Vale para todos los barrios. Cuenta sólo los productos, sin el domicilio. 0 = sin mínimo.</span></label>' +
        '<div class="campo"><span>Barrios de domicilio</span>' +
        '<div class="zb-resumen"><span id="scZonas"></span>' +
        '<button type="button" class="btn btn--fantasma btn--xs" id="scBarrios">🛵 Ver y cambiar</button></div></div>' +
        '<div class="campo"><span>Métodos de pago y cuentas de esta sede</span>' +
        '<p class="mini tenue" style="margin:0 0 8px">Desmarca los que esta sede no recibe. Si la sede tiene su propia ' +
        'cuenta, escríbela; vacía, se usa la de la empresa (⚙️ Configuración).</p>' +
        (metodosEmpresa.length
          ? metodosEmpresa.map(filaMetodo).join('')
          : '<p class="mini">La empresa no tiene métodos de pago activos.</p>') +
        '</div>' +
        '</details>' +

        '<div class="fila fila--fin">' +
        '<button class="btn btn--fantasma" id="scNo">Cancelar</button>' +
        '<button class="btn btn--rojo" id="scSi">' + (sucursalId ? 'Guardar' : 'Crear unidad') + '</button></div>',
    });

    function pintarLogo() {
      const tipo = S.getTipoNegocio(U.$('#scTipo', m.raiz).value);
      U.$('#scLogoVista', m.raiz).innerHTML = logo
        ? '<img class="unidad__logo" src="' + logo + '" alt="Logo">'
        : '<span class="unidad__logo unidad__logo--icono">' + tipo.icono + '</span>';
      U.$('#scQuitarLogo', m.raiz).classList.toggle('oculto', !logo);
    }
    pintarLogo();
    U.$('#scTipo', m.raiz).addEventListener('change', pintarLogo);
    U.$('#scQuitarLogo', m.raiz).onclick = function () {
      logo = '';
      pintarLogo();
    };
    U.$('#scLogo', m.raiz).addEventListener('change', function () {
      const archivo = this.files && this.files[0];
      if (!archivo) return;
      // Un logo no necesita más de 320 px: pesa poco y carga rápido en el portal
      U.comprimirImagen(archivo, { ladoMaximoPx: 320, pesoGuardadoMaximoKB: 250 })
        .then(function (res) {
          logo = res.dataUrl;
          pintarLogo();
        })
        .catch((err) => U.toast(err.message, 'error'));
    });

    function pintarZonas() {
      const costos = zonas.map((z) => Number(z.costo) || 0);
      const min = Math.min.apply(null, costos);
      const max = Math.max.apply(null, costos);
      U.$('#scZonas', m.raiz).textContent = !zonas.length
        ? 'Sin barrios'
        : zonas.length + (zonas.length === 1 ? ' barrio' : ' barrios') + ' · ' +
          (min === max ? U.money(min) : U.money(min) + ' a ' + U.money(max));
    }
    pintarZonas();
    U.$('#scBarrios', m.raiz).onclick = function () {
      const alTerminar = function (nuevas) {
        zonas = nuevas;
        pintarZonas();
      };
      // La sede nueva todavía no existe: sus barrios se guardan con ella
      if (sucursalId) editarBarriosDeSede(s.id, alTerminar);
      else editarBarrios(U.$('#scNombre', m.raiz).value.trim() || 'la sede', zonas, alTerminar);
    };

    U.$('#scNo', m.raiz).onclick = m.cerrar;
    U.$('#scSi', m.raiz).onclick = function () {
      const nombre = U.$('#scNombre', m.raiz).value.trim();
      if (nombre.length < 2) return U.toast('Escribe el nombre del local.', 'error');
      const color = U.$('#scMarcaColor', m.raiz).value.trim();
      if (color && !/^#[0-9a-f]{6}$/i.test(color))
        return U.toast('El color propio debe tener el formato #RRGGBB.', 'error');

      const metodosPago = Array.prototype.slice
        .call(m.raiz.querySelectorAll('[data-mp]'))
        .map(function (f) {
          const cuenta = f.querySelector('[data-mp-cuenta]');
          const titular = f.querySelector('[data-mp-titular]');
          return {
            id: f.dataset.mp,
            activo: f.querySelector('[data-mp-activo]').checked,
            cuenta: cuenta ? cuenta.value.trim() : '',
            titular: titular ? titular.value.trim() : '',
          };
        });
      if (metodosEmpresa.length && !metodosPago.some((x) => x.activo))
        return U.toast('Deja al menos un método de pago en esta sede.', 'error');

      try {
        S.guardarSucursal({
          id: s.id || undefined,
          nombre: nombre,
          tipoNegocio: U.$('#scTipo', m.raiz).value,
          activa: U.$('#scEstado', m.raiz).value === 'activa',
          corto: U.$('#scCorto', m.raiz).value.trim(),
          direccion: U.$('#scDireccion', m.raiz).value.trim(),
          ciudad: U.$('#scCiudad', m.raiz).value.trim(),
          telefono: U.$('#scTelefono', m.raiz).value.trim(),
          whatsapp: U.$('#scWhatsapp', m.raiz).value.replace(/\D/g, ''),
          horario: U.$('#scHorario', m.raiz).value.trim(),
          mapa: U.$('#scMapa', m.raiz).value.trim(),
          mesas: Number(U.$('#scMesas', m.raiz).value) || 0,
          color: U.$('#scColor', m.raiz).value,
          zonas: zonas,
          pedidoMinimo: Math.max(0, Number(U.$('#scMinimo', m.raiz).value) || 0),
          metodosPago: metodosPago,
          branding: { logo: logo, color: color },
        });
      } catch (err) {
        return U.toast(err.message, 'error');
      }

      m.cerrar();
      U.toast(sucursalId ? 'Unidad actualizada.' : 'Unidad creada. Empieza con su carta y su stock vacíos.');
      avisarCambio();
    };
  }

  /* =================================================================
     HELPERS
     ================================================================= */
  function kpi(label, valor, extra, color) {
    return (
      '<div class="kpi' + (color ? ' kpi--' + color : '') + '">' +
      '<div class="kpi__label">' + U.esc(label) + '</div>' +
      '<div class="kpi__valor">' + valor + '</div>' +
      (extra ? '<div class="kpi__extra">' + U.esc(extra) + '</div>' : '') +
      '</div>'
    );
  }

  /* Store ya emite su propio evento al escribir; esto refresca lo local. */
  function avisarCambio() {
    refrescar();
  }

  return {
    iniciar: iniciar,
    refrescar: refrescar,
  };
})();
