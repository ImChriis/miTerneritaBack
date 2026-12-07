import { BadRequestException } from '@nestjs/common';
import { CONSUMO_MINIMO_POR_PERSONA } from '../consumeDetails/menu';
import { fromCents, toCents } from '../common/money';

/** Ticket sin costo (status 0) cuyo QR sirve el consumo en puerta y barra. */
export const TICKET_CONSUMO = 'Consumo';

/** 4000 -> 'REF 40,00', como ve el cliente los montos. */
const ref = (cents: number) =>
  `REF ${fromCents(cents).toFixed(2).replace('.', ',')}`;

/**
 * Compra en un evento con ticketera externa: sin entradas ni puestos y con un
 * consumo minimo por persona. Sin BD para poder probarla sola. Devuelve las
 * personas para las que es el consumo.
 */
export function validarConsumoExterno(compra: {
  items?: readonly unknown[];
  asientos?: readonly unknown[];
  personas?: number;
  /** Lineas de consumo ya resueltas, con su total en USD. */
  consumos: readonly { total: number }[];
}): number {
  if (compra.items?.length || compra.asientos?.length) {
    throw new BadRequestException(
      'Las entradas de este evento se venden en la ticketera externa',
    );
  }
  const personas = compra.personas ?? 0;
  if (!Number.isInteger(personas) || personas < 1) {
    throw new BadRequestException('Indica para cuantas personas es el consumo');
  }
  if (compra.consumos.length === 0) {
    throw new BadRequestException('Elige al menos un producto de consumo');
  }
  const porPersona = toCents(CONSUMO_MINIMO_POR_PERSONA);
  const pedido = compra.consumos.reduce((s, c) => s + toCents(c.total), 0);
  if (pedido < porPersona * personas) {
    throw new BadRequestException(
      `El consumo minimo es ${ref(porPersona * personas)} (${ref(porPersona)} por persona)`,
    );
  }
  return personas;
}
