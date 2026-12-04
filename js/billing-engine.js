// js/billing-engine.js
import {
  db,
  doc,
  getDoc,
  getDocs,
  setDoc,
  collection,
  query,
  where,
  orderBy,
  runTransaction,
  serverTimestamp,
  formatCOP
} from './firebase-config.js';

export const BILLING_CONSTANTS = Object.freeze({
  TIMEZONE: 'America/Bogota',
  DEFAULT_TARIFA_BASE: 1000,         // $1.000 COP estándar (configurable, ej: $1.200)
  DEFAULT_TARIFA_VOLUMEN: 900,       // $900 COP al alcanzar >= 100 pedidos/día
  DEFAULT_META_VOLUMEN: 100,
  DEFAULT_LIMITE_DEUDA_PEDIDOS: 10,  // Bloqueo suave al acumular 10 pedidos en deuda
  CORTE_HORA: 23,
  CORTE_MINUTO: 55,
  ESTADOS_FACTURABLES: ['ENTREGADO', 'NOVEDAD_EN_SITIO'],
  ESTADOS_NO_FACTURABLES: ['CANCELADO', 'BORRADOR']
});

export function obtenerFechaColombia(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BILLING_CONSTANTS.TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

export function obtenerHoraColombia(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: BILLING_CONSTANTS.TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
  return { hour: map.hour, minute: map.minute, second: map.second };
}

export function normalizarEstadoPedido(estado = '') {
  return String(estado || '').trim().toUpperCase().replace(/\s+/g, '_');
}

export function esEstadoFacturable(estado) {
  return BILLING_CONSTANTS.ESTADOS_FACTURABLES.includes(normalizarEstadoPedido(estado));
}

export function esEstadoNoFacturable(estado) {
  return BILLING_CONSTANTS.ESTADOS_NO_FACTURABLES.includes(normalizarEstadoPedido(estado));
}

export function refEmpresa(empresaId) {
  return doc(db, 'empresas', empresaId);
}

export function refBilling(empresaId) {
  return doc(db, 'empresas', empresaId, 'privado_plataforma', 'billing');
}

export function refLiquidacionDia(empresaId, fechaStr) {
  return doc(db, 'empresas', empresaId, 'liquidaciones_diarias', fechaStr);
}

export function colPedidosEmpresa(empresaId) {
  return collection(db, 'empresas', empresaId, 'pedidos');
}

export function normalizarConfigBilling(data = {}) {
  const tarifaBase = Number(data.tarifaBase ?? data.valorPorPedido) > 0
    ? Number(data.tarifaBase ?? data.valorPorPedido)
    : BILLING_CONSTANTS.DEFAULT_TARIFA_BASE;
  const tarifaVolumen = Number(data.tarifaVolumen) > 0
    ? Number(data.tarifaVolumen)
    : BILLING_CONSTANTS.DEFAULT_TARIFA_VOLUMEN;
  const metaVolumen = Number(data.metaVolumen) > 0
    ? Number(data.metaVolumen)
    : BILLING_CONSTANTS.DEFAULT_META_VOLUMEN;
  const limiteDeudaPedidos = Number(data.limiteDeudaPedidos) > 0
    ? Number(data.limiteDeudaPedidos)
    : BILLING_CONSTANTS.DEFAULT_LIMITE_DEUDA_PEDIDOS;

  const saldoCop = Number(data.saldoCop ?? data.saldo ?? 0);
  const pedidosDeudaReg = Number(data.pedidosDeuda || 0);
  const deudaPorSaldo = saldoCop < 0 ? Math.ceil(Math.abs(saldoCop) / tarifaBase) : 0;
  const pedidosDeuda = Math.max(pedidosDeudaReg, deudaPorSaldo);
  const saldoNegativoLimite = -(limiteDeudaPedidos * tarifaBase);

  const modalidad = data.modeloCobro || data.modoCobro || data.modalidad || 'por_pedido';
  const excedeLimite =
    modalidad !== 'membresia_semanal' &&
    (pedidosDeuda >= limiteDeudaPedidos || saldoCop <= saldoNegativoLimite);

  return {
    modalidad,
    tarifaBase,
    tarifaVolumen,
    metaVolumen,
    limiteDeudaPedidos,
    saldoCop,
    saldo: saldoCop,
    pedidosDeuda,
    saldoNegativoLimite,
    bloqueado_por_mora: Boolean(data.bloqueado_por_mora) || excedeLimite,
    membresiaVence: data.membresiaVence || null
  };
}

export async function verificarEstadoOperativoEmpresa(empresaId) {
  if (!empresaId) {
    return {
      puedeCrearPedidos: false,
      suspendida: true,
      bloqueado_por_mora: false,
      mensaje: 'Cuenta temporalmente inactiva. Contacte a soporte técnico.'
    };
  }

  const empSnap = await getDoc(refEmpresa(empresaId));
  if (!empSnap.exists()) {
    return {
      puedeCrearPedidos: false,
      suspendida: true,
      bloqueado_por_mora: false,
      mensaje: 'Cuenta temporalmente inactiva. Contacte a soporte técnico.'
    };
  }

  const empData = empSnap.data() || {};
  if (empData.estado === 'suspendida' || empData.estado === 'inactiva') {
    return {
      puedeCrearPedidos: false,
      suspendida: true,
      bloqueado_por_mora: true,
      mensaje: 'Cuenta temporalmente inactiva. Contacte a soporte técnico.'
    };
  }

  let billingInfo = null;
  try {
    const bilSnap = await getDoc(refBilling(empresaId));
    if (bilSnap.exists()) billingInfo = normalizarConfigBilling(bilSnap.data());
  } catch (_) {}

  const bloqueadoPorMora = Boolean(empData.bloqueado_por_mora) || Boolean(billingInfo?.bloqueado_por_mora);

  return {
    puedeCrearPedidos: !bloqueadoPorMora,
    suspendida: false,
    bloqueado_por_mora: bloqueadoPorMora,
    billing: billingInfo,
    mensaje: bloqueadoPorMora
      ? 'Creación de nuevos pedidos pausada por límite de saldo/facturación pendiente. Los pedidos ya activos en ruta continúan normalmente.'
      : ''
  };
}

/**
 * Marca el pedido como PENDIENTE_CORTE (si es ENTREGADO o NOVEDAD_EN_SITIO)
 * o NO_FACTURABLE (si es CANCELADO o BORRADOR).
 * Controla en tiempo real la deuda máxima de 10 pedidos y activa bloqueado_por_mora = true.
 */
export async function registrarEstadoFacturacionPedido({
  empresaId,
  pedidoId,
  nuevoEstado
}) {
  if (!empresaId || !pedidoId) throw new Error('empresaId y pedidoId requeridos');

  const estadoNorm = normalizarEstadoPedido(nuevoEstado);
  const pedidoRef = doc(db, 'empresas', empresaId, 'pedidos', pedidoId);
  const billingRef = refBilling(empresaId);
  const empresaRef = refEmpresa(empresaId);
  const fechaOperacion = obtenerFechaColombia();

  return runTransaction(db, async (tx) => {
    const [pedSnap, bilSnap, empSnap] = await Promise.all([
      tx.get(pedidoRef),
      tx.get(billingRef),
      tx.get(empresaRef)
    ]);

    if (!pedSnap.exists()) return { omitido: true };
    const pedData = pedSnap.data() || {};

    if (esEstadoNoFacturable(estadoNorm)) {
      if (pedData.facturacionEstado !== 'LIQUIDADO') {
        tx.update(pedidoRef, {
          facturacionEstado: 'NO_FACTURABLE',
          costoPlataforma: 0,
          fechaOperacion: pedData.fechaOperacion || fechaOperacion,
          updatedAt: serverTimestamp()
        });
      }
      return { facturable: false, costoProvisional: 0 };
    }

    if (!esEstadoFacturable(estadoNorm)) {
      return { facturable: false, omitido: true };
    }

    if (
      pedData.facturacionEstado === 'PENDIENTE_CORTE' ||
      pedData.facturacionEstado === 'LIQUIDADO'
    ) {
      return {
        facturable: true,
        yaContabilizado: true,
        bloqueado_por_mora: Boolean(empSnap.data()?.bloqueado_por_mora)
      };
    }

    const bilRaw = bilSnap.exists() ? bilSnap.data() : {};
    const cfg = normalizarConfigBilling(bilRaw);

    const cargoProvisional = cfg.modalidad === 'membresia_semanal' ? 0 : cfg.tarifaBase;
    const nuevoSaldo = cfg.saldoCop - cargoProvisional;
    const sumaDeudaPedido = cfg.saldoCop >= cargoProvisional ? 0 : 1;
    const nuevosPedidosDeuda = cfg.modalidad === 'membresia_semanal'
      ? 0
      : Math.max(
          cfg.pedidosDeuda + sumaDeudaPedido,
          nuevoSaldo < 0 ? Math.ceil(Math.abs(nuevoSaldo) / cfg.tarifaBase) : 0
        );

    const activarBloqueo =
      cfg.modalidad !== 'membresia_semanal' &&
      (nuevosPedidosDeuda >= cfg.limiteDeudaPedidos || nuevoSaldo <= cfg.saldoNegativoLimite);

    tx.update(pedidoRef, {
      facturacionEstado: 'PENDIENTE_CORTE',
      estadoFacturable: estadoNorm,
      costoPlataformaProvisional: cargoProvisional,
      fechaOperacion: pedData.fechaOperacion || fechaOperacion,
      updatedAt: serverTimestamp()
    });

    if (bilSnap.exists()) {
      tx.update(billingRef, {
        saldoCop: nuevoSaldo,
        saldo: nuevoSaldo,
        pedidosDeuda: nuevosPedidosDeuda,
        bloqueado_por_mora: Boolean(bilRaw.bloqueado_por_mora) || activarBloqueo,
        actualizadoEn: serverTimestamp()
      });
    }

    if (activarBloqueo && empSnap.exists() && empSnap.data()?.bloqueado_por_mora !== true) {
      tx.update(empresaRef, {
        bloqueado_por_mora: true,
        updatedAt: serverTimestamp()
      });
    }

    const movRef = doc(collection(db, 'empresas', empresaId, 'privado_plataforma', 'billing', 'movimientos'));
    tx.set(movRef, {
      tipo: 'DEBITO_PEDIDO',
      pedidoId,
      numeroOrden: pedData.numeroOrden || pedidoId.slice(0, 6),
      estadoPedido: estadoNorm,
      fechaOperacion,
      monto: -cargoProvisional,
      saldoResultante: nuevoSaldo,
      pedidosDeudaResultante: nuevosPedidosDeuda,
      fecha: serverTimestamp(),
      creadoEn: serverTimestamp()
    });

    return {
      facturable: true,
      cargoProvisional,
      nuevoSaldo,
      pedidosDeuda: nuevosPedidosDeuda,
      bloqueado_por_mora: Boolean(bilRaw.bloqueado_por_mora) || activarBloqueo
    };
  });
}

export function calcularTarifaDelDia(cantidadFacturable, billingConfig) {
  const cfg = normalizarConfigBilling(billingConfig);
  const cumpleMeta = Number(cantidadFacturable) >= cfg.metaVolumen;
  const tarifaAplicada = cumpleMeta ? cfg.tarifaVolumen : cfg.tarifaBase;
  return {
    cumpleMeta,
    tarifaAplicada,
    tarifaBase: cfg.tarifaBase,
    tarifaVolumen: cfg.tarifaVolumen,
    metaVolumen: cfg.metaVolumen,
    totalAPagar: Number(cantidadFacturable) * tarifaAplicada
  };
}

export async function ejecutarCorteDiarioEmpresa(
  empresaId,
  fechaStr = obtenerFechaColombia(),
  { cierreDefinitivo = false } = {}
) {
  if (!empresaId) throw new Error('empresaId requerido');

  const [bilSnap, pedidosSnap] = await Promise.all([
    getDoc(refBilling(empresaId)),
    getDocs(colPedidosEmpresa(empresaId))
  ]);

  const cfg = normalizarConfigBilling(bilSnap.exists() ? bilSnap.data() : {});

  const entregados = [];
  const novedadEnSitio = [];
  const noFacturables = [];

  pedidosSnap.forEach((d) => {
    const p = { id: d.id, ...d.data() };
    const fOp = p.fechaOperacion || (
      p.entregadoEn?.toDate
        ? obtenerFechaColombia(p.entregadoEn.toDate())
        : (p.creadoEn?.toDate ? obtenerFechaColombia(p.creadoEn.toDate()) : '')
    );
    if (fOp !== fechaStr) return;

    const est = normalizarEstadoPedido(p.estadoFacturable || p.estado);
    if (est === 'ENTREGADO') entregados.push(p);
    else if (est === 'NOVEDAD_EN_SITIO') novedadEnSitio.push(p);
    else if (esEstadoNoFacturable(est)) noFacturables.push(p);
  });

  const facturables = [...entregados, ...novedadEnSitio];
  const calculo = calcularTarifaDelDia(facturables.length, cfg);

  const tarifaFinal = cfg.modalidad === 'membresia_semanal' ? 0 : calculo.tarifaAplicada;
  const totalAPagar = cfg.modalidad === 'membresia_semanal' ? 0 : calculo.totalAPagar;

  const liqRef = refLiquidacionDia(empresaId, fechaStr);
  const liqExistente = await getDoc(liqRef);
  if (liqExistente.exists() && liqExistente.data()?.estado === 'PAGADA') {
    return { ...liqExistente.data(), id: liqExistente.id, yaPagada: true };
  }

  const resumen = {
    empresaId,
    fecha: fechaStr,
    totalEntregados: entregados.length,
    totalNovedadEnSitio: novedadEnSitio.length,
    totalNoFacturables: noFacturables.length,
    totalFacturables: facturables.length,
    metaVolumen: calculo.metaVolumen,
    cumpleMetaVolumen: calculo.cumpleMeta,
    tarifaAplicada: tarifaFinal,
    tarifaBaseEmpresa: cfg.tarifaBase,
    tarifaDescuentoVolumen: cfg.tarifaVolumen,
    totalAPagar,
    pedidosFacturablesIds: facturables.map((p) => p.id),
    pedidosDetalle: facturables.map((p) => ({
      id: p.id,
      numeroOrden: p.numeroOrden || p.id.slice(0, 6),
      estado: normalizarEstadoPedido(p.estadoFacturable || p.estado),
      restauranteNombre: p.restauranteNombre || p.origen?.textoNormalizado || '-',
      domiciliarioNombre: p.domiciliarioNombre || '-',
      valorEnvio: Number(p.valorEnvio || 0),
      tarifaPlataforma: tarifaFinal,
      reglaTarifa: calculo.cumpleMeta ? `VOLUMEN_${cfg.metaVolumen}+` : 'TARIFA_BASE',
      facturacionEstado: cierreDefinitivo ? 'LIQUIDADO' : (p.facturacionEstado || 'PENDIENTE_CORTE')
    })),
    estado: cierreDefinitivo
      ? (cfg.saldoCop >= 0 ? 'CUBIERTO_PREPAGO' : 'PENDIENTE_PAGO')
      : 'PRE_CORTE',
    corteEjecutadoEn: serverTimestamp()
  };

  await setDoc(liqRef, resumen, { merge: true });

  if (cierreDefinitivo) {
    let ajusteDescuentoTotal = 0;
    for (const p of facturables) {
      const yaEstabaContado =
        p.facturacionEstado === 'PENDIENTE_CORTE' || p.facturacionEstado === 'LIQUIDADO';
      const prov = yaEstabaContado
        ? Number(p.costoPlataformaProvisional ?? cfg.tarifaBase)
        : 0;

      if (p.facturacionEstado !== 'LIQUIDADO') {
        ajusteDescuentoTotal += (prov - tarifaFinal);
      }

      await setDoc(doc(db, 'empresas', empresaId, 'pedidos', p.id), {
        facturacionEstado: 'LIQUIDADO',
        costoPlataforma: tarifaFinal,
        liquidacionFecha: fechaStr,
        fechaOperacion: fechaStr,
        updatedAt: serverTimestamp()
      }, { merge: true });
    }

    if (ajusteDescuentoTotal !== 0 && cfg.modalidad !== 'membresia_semanal') {
      await runTransaction(db, async (tx) => {
        const bilSnapTx = await tx.get(refBilling(empresaId));
        if (!bilSnapTx.exists()) return;
        const cfgTx = normalizarConfigBilling(bilSnapTx.data());
        const nuevoSaldo = cfgTx.saldoCop + ajusteDescuentoTotal;
        const nuevaDeuda = nuevoSaldo < 0
          ? Math.ceil(Math.abs(nuevoSaldo) / cfgTx.tarifaBase)
          : 0;
        const debeBloquear =
          nuevaDeuda >= cfgTx.limiteDeudaPedidos || nuevoSaldo <= cfgTx.saldoNegativoLimite;

        tx.update(refBilling(empresaId), {
          saldoCop: nuevoSaldo,
          saldo: nuevoSaldo,
          pedidosDeuda: nuevaDeuda,
          bloqueado_por_mora: debeBloquear,
          actualizadoEn: serverTimestamp()
        });

        tx.update(refEmpresa(empresaId), {
          bloqueado_por_mora: debeBloquear,
          updatedAt: serverTimestamp()
        });

        const movRef = doc(collection(db, 'empresas', empresaId, 'privado_plataforma', 'billing', 'movimientos'));
        tx.set(movRef, {
          tipo: 'AJUSTE_CORTE_DIARIO',
          fechaOperacion: fechaStr,
          monto: ajusteDescuentoTotal,
          nota: `Corte ${fechaStr}: ${facturables.length} pedidos x ${formatCOP(tarifaFinal)}`,
          saldoResultante: nuevoSaldo,
          fecha: serverTimestamp(),
          creadoEn: serverTimestamp()
        });
      });
    }
  }

  return resumen;
}

export function programarCorteAutomatico2355(empresaId, onCorteCompletado = null) {
  if (!empresaId) return () => {};
  let timerId = null;

  const verificarAyer = async () => {
    try {
      const ayerStr = obtenerFechaColombia(new Date(Date.now() - 86400000));
      const snap = await getDoc(refLiquidacionDia(empresaId, ayerStr));
      if (!snap.exists() || snap.data()?.estado === 'PRE_CORTE') {
        const res = await ejecutarCorteDiarioEmpresa(empresaId, ayerStr, { cierreDefinitivo: true });
        if (typeof onCorteCompletado === 'function') onCorteCompletado(res);
      }
    } catch (e) {
      console.warn('[billing-engine] Revisión de corte pendiente:', e.message);
    }
  };

  const agendar = () => {
    const { hour, minute, second } = obtenerHoraColombia();
    const ahoraSeg = hour * 3600 + minute * 60 + second;
    const corteSeg = BILLING_CONSTANTS.CORTE_HORA * 3600 + BILLING_CONSTANTS.CORTE_MINUTO * 60;
    let diffSeg = corteSeg - ahoraSeg;
    if (diffSeg <= 0) diffSeg += 86400;

    timerId = setTimeout(async () => {
      try {
        const res = await ejecutarCorteDiarioEmpresa(empresaId, obtenerFechaColombia(), { cierreDefinitivo: true });
        if (typeof onCorteCompletado === 'function') onCorteCompletado(res);
      } catch (e) {
        console.error('[billing-engine] Error corte 23:55:', e);
      } finally {
        agendar();
      }
    }, diffSeg * 1000);
  };

  verificarAyer();
  agendar();

  return () => {
    if (timerId) clearTimeout(timerId);
  };
}

export async function aplicarRecargaManual({
  empresaId,
  monto,
  medioPago = 'EFECTIVO',
  nota = '',
  operadorUid,
  operadorRol
}) {
  if (!['superadmin', 'cajero_plataforma'].includes(String(operadorRol || '').toLowerCase())) {
    throw new Error('Acceso denegado: solo SuperAdmin o Cajero de Plataforma pueden acreditar recargas.');
  }
  const montoNum = Number(monto);
  if (!empresaId || !(montoNum > 0)) {
    throw new Error('Empresa y monto mayor a 0 son obligatorios.');
  }

  return runTransaction(db, async (tx) => {
    const [bilSnap, empSnap] = await Promise.all([
      tx.get(refBilling(empresaId)),
      tx.get(refEmpresa(empresaId))
    ]);

    const bilRaw = bilSnap.exists() ? bilSnap.data() : {};
    const cfg = normalizarConfigBilling(bilRaw);
    const nuevoSaldo = cfg.saldoCop + montoNum;
    const nuevaDeudaPedidos = nuevoSaldo < 0
      ? Math.ceil(Math.abs(nuevoSaldo) / cfg.tarifaBase)
      : 0;
    const sigueBloqueado =
      nuevaDeudaPedidos >= cfg.limiteDeudaPedidos || nuevoSaldo <= cfg.saldoNegativoLimite;

    tx.set(refBilling(empresaId), {
      ...bilRaw,
      modeloCobro: cfg.modalidad,
      modoCobro: cfg.modalidad,
      tarifaBase: cfg.tarifaBase,
      tarifaVolumen: cfg.tarifaVolumen,
      metaVolumen: cfg.metaVolumen,
      limiteDeudaPedidos: cfg.limiteDeudaPedidos,
      saldoCop: nuevoSaldo,
      saldo: nuevoSaldo,
      pedidosDeuda: nuevaDeudaPedidos,
      bloqueado_por_mora: sigueBloqueado,
      ultimaRecarga: serverTimestamp(),
      actualizadoEn: serverTimestamp()
    }, { merge: true });

    if (empSnap.exists()) {
      tx.update(refEmpresa(empresaId), {
        bloqueado_por_mora: sigueBloqueado,
        updatedAt: serverTimestamp()
      });
    }

    const movRef = doc(collection(db, 'empresas', empresaId, 'privado_plataforma', 'billing', 'movimientos'));
    tx.set(movRef, {
      tipo: 'recarga_saldo',
      medioPago,
      monto: montoNum,
      nota,
      cajeroUid: operadorUid || null,
      operadorRol,
      saldoResultante: nuevoSaldo,
      pedidosDeudaResultante: nuevaDeudaPedidos,
      desbloqueada: !sigueBloqueado,
      fecha: serverTimestamp(),
      creadoEn: serverTimestamp()
    });

    return {
      nuevoSaldo,
      pedidosDeuda: nuevaDeudaPedidos,
      bloqueado_por_mora: sigueBloqueado
    };
  });
}

export async function marcarLiquidacionPagada({
  empresaId,
  fechaId,
  medioPago = 'TRANSFERENCIA',
  referencia = '',
  operadorUid,
  operadorRol
}) {
  if (!['superadmin', 'cajero_plataforma'].includes(String(operadorRol || '').toLowerCase())) {
    throw new Error('Solo SuperAdmin o Cajero de Plataforma pueden marcar una liquidación como pagada.');
  }

  return runTransaction(db, async (tx) => {
    const liqRef = refLiquidacionDia(empresaId, fechaId);
    const bilRef = refBilling(empresaId);
    const empRef = refEmpresa(empresaId);

    const [liqSnap, bilSnap, empSnap] = await Promise.all([
      tx.get(liqRef),
      tx.get(bilRef),
      tx.get(empRef)
    ]);

    if (!liqSnap.exists()) throw new Error('Liquidación diaria no encontrada.');
    const liq = liqSnap.data();
    if (liq.estado === 'PAGADA') return { yaPagada: true };

    const montoPagado = Number(liq.totalAPagar || 0);
    const bilRaw = bilSnap.exists() ? bilSnap.data() : {};
    const cfg = normalizarConfigBilling(bilRaw);

    const nuevoSaldo = cfg.saldoCop + montoPagado;
    const nuevaDeudaPedidos = nuevoSaldo < 0
      ? Math.ceil(Math.abs(nuevoSaldo) / cfg.tarifaBase)
      : 0;
    const sigueBloqueado =
      nuevaDeudaPedidos >= cfg.limiteDeudaPedidos || nuevoSaldo <= cfg.saldoNegativoLimite;

    tx.update(liqRef, {
      estado: 'PAGADA',
      medioPago,
      referenciaPago: referencia,
      pagadoPorUid: operadorUid || null,
      pagadoPorRol: operadorRol,
      pagadoEn: serverTimestamp()
    });

    tx.set(bilRef, {
      saldoCop: nuevoSaldo,
      saldo: nuevoSaldo,
      pedidosDeuda: nuevaDeudaPedidos,
      bloqueado_por_mora: sigueBloqueado,
      actualizadoEn: serverTimestamp()
    }, { merge: true });

    if (empSnap.exists()) {
      tx.update(empRef, {
        bloqueado_por_mora: sigueBloqueado,
        updatedAt: serverTimestamp()
      });
    }

    const movRef = doc(collection(db, 'empresas', empresaId, 'privado_plataforma', 'billing', 'movimientos'));
    tx.set(movRef, {
      tipo: 'PAGO_LIQUIDACION_DIARIA',
      fechaLiquidacion: fechaId,
      monto: montoPagado,
      medioPago,
      nota: referencia || `Pago liquidación ${fechaId}`,
      cajeroUid: operadorUid || null,
      saldoResultante: nuevoSaldo,
      fecha: serverTimestamp(),
      creadoEn: serverTimestamp()
    });

    return {
      pagada: true,
      montoPagado,
      nuevoSaldo,
      pedidosDeuda: nuevaDeudaPedidos,
      bloqueado_por_mora: sigueBloqueado
    };
  });
}

export async function obtenerHistorialLiquidacionesDiarias(empresaId) {
  const snap = await getDocs(
    query(collection(db, 'empresas', empresaId, 'liquidaciones_diarias'), orderBy('fecha', 'desc'))
  );
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

function escaparCSV(valor) {
  const txt = String(valor ?? '');
  return /[",;\n]/.test(txt) ? `"${txt.replace(/"/g, '""')}"` : txt;
}

export function generarCSVSoporteLiquidacion(liquidacion, nombreEmpresa = 'Agencia') {
  const detalle = Array.isArray(liquidacion?.pedidosDetalle) ? liquidacion.pedidosDetalle : [];
  const filas = [
    ['SOPORTE CONTABLE DE LIQUIDACION DIARIA'],
    ['Agencia', nombreEmpresa],
    ['Fecha Operacion', liquidacion?.fecha || ''],
    ['Estado Liquidacion', liquidacion?.estado || ''],
    ['Pedidos Entregados', liquidacion?.totalEntregados ?? 0],
    ['Pedidos Novedad en Sitio', liquidacion?.totalNovedadEnSitio ?? 0],
    ['Pedidos No Facturables ($0)', liquidacion?.totalNoFacturables ?? 0],
    ['Total Pedidos Facturables', liquidacion?.totalFacturables ?? 0],
    ['Meta Volumen Aplicada', liquidacion?.cumpleMetaVolumen ? `SI (>= ${liquidacion?.metaVolumen})` : 'NO'],
    ['Tarifa Unitaria Aplicada (COP)', liquidacion?.tarifaAplicada ?? 0],
    ['TOTAL LIQUIDADO (COP)', liquidacion?.totalAPagar ?? 0],
    [],
    [
      'Fecha',
      'ID Pedido',
      'Orden',
      'Estado Operativo',
      'Origen / Restaurante',
      'Domiciliario',
      'Valor Envio (COP)',
      'Tarifa Liquidada (COP)',
      'Regla Aplicada',
      'Estado Facturacion'
    ]
  ];

  for (const item of detalle) {
    filas.push([
      liquidacion?.fecha || '',
      item.id || '',
      item.numeroOrden || '',
      item.estado || '',
      item.restauranteNombre || '-',
      item.domiciliarioNombre || '-',
      item.valorEnvio ?? 0,
      item.tarifaPlataforma ?? liquidacion?.tarifaAplicada ?? 0,
      item.reglaTarifa || '',
      item.facturacionEstado || ''
    ]);
  }

  return '\uFEFF' + filas.map((cols) => cols.map(escaparCSV).join(';')).join('\r\n');
}

export function descargarCSVSoporte(liquidacion, nombreEmpresa = 'Agencia') {
  const csv = generarCSVSoporteLiquidacion(liquidacion, nombreEmpresa);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const slugNombre = String(nombreEmpresa).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  a.href = url;
  a.download = `liquidacion-${slugNombre}-${liquidacion?.fecha || obtenerFechaColombia()}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}