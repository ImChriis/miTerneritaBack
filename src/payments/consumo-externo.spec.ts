import { BadRequestException } from '@nestjs/common';
import { TICKET_CONSUMO, validarConsumoExterno } from './consumo-externo';

const ENTRADAS_FUERA =
  'Las entradas de este evento se venden en la ticketera externa';
const SIN_PERSONAS = 'Indica para cuantas personas es el consumo';
const SIN_CONSUMO = 'Elige al menos un producto de consumo';

type Compra = Parameters<typeof validarConsumoExterno>[0];

/** El mensaje del 400; falla si no lanza o si lanza otra cosa. */
function error400(compra: Compra): string {
  try {
    validarConsumoExterno(compra);
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    expect((e as BadRequestException).getStatus()).toBe(400);
    return (e as BadRequestException).message;
  }
  throw new Error('validarConsumoExterno no rechazo la compra');
}

const lineas = (...totales: number[]) => totales.map((total) => ({ total }));

describe('validarConsumoExterno', () => {
  it('names the free ticket "Consumo"', () => {
    expect(TICKET_CONSUMO).toBe('Consumo');
  });

  describe('rejections and their order', () => {
    it('rejects entradas (items) sent for an external event', () => {
      expect(
        error400({
          items: [{ idTicket: 1, cantidad: 1 }],
          personas: 2,
          consumos: lineas(50),
        }),
      ).toBe(ENTRADAS_FUERA);
    });

    it('rejects seats (asientos) sent for an external event', () => {
      expect(
        error400({ asientos: ['5A'], personas: 2, consumos: lineas(50) }),
      ).toBe(ENTRADAS_FUERA);
    });

    it('reports the entradas error first, even with no personas and no consumo', () => {
      expect(
        error400({ items: [{ idTicket: 1, cantidad: 1 }], consumos: [] }),
      ).toBe(ENTRADAS_FUERA);
    });

    it('accepts empty items and asientos lists', () => {
      expect(
        validarConsumoExterno({
          items: [],
          asientos: [],
          personas: 1,
          consumos: lineas(10),
        }),
      ).toBe(1);
    });

    it.each([
      ['undefined', undefined],
      ['0', 0],
      ['1.5', 1.5],
      ['-1', -1],
      ['NaN', Number.NaN],
    ])('asks for personas when personas is %s', (_nombre, personas) => {
      expect(error400({ personas, consumos: lineas(100) })).toBe(SIN_PERSONAS);
    });

    it('asks for personas before asking for products', () => {
      expect(error400({ consumos: [] })).toBe(SIN_PERSONAS);
    });

    it('asks for at least one product when consumos is empty', () => {
      expect(error400({ personas: 2, consumos: [] })).toBe(SIN_CONSUMO);
    });

    it('checks products before the minimum', () => {
      expect(error400({ personas: 10, consumos: [] })).toBe(SIN_CONSUMO);
    });
  });

  describe('minimum of REF 10,00 per person', () => {
    it('passes with exactly the minimum (4 personas, 40.00)', () => {
      expect(validarConsumoExterno({ personas: 4, consumos: lineas(40) })).toBe(
        4,
      );
    });

    it('rejects 39.99 for 4 personas with the total and per-person minimum', () => {
      expect(error400({ personas: 4, consumos: lineas(39.99) })).toBe(
        'El consumo minimo es REF 40,00 (REF 10,00 por persona)',
      );
    });

    it('rejects 9.99 for 1 persona', () => {
      expect(error400({ personas: 1, consumos: lineas(5, 4.99) })).toBe(
        'El consumo minimo es REF 10,00 (REF 10,00 por persona)',
      );
    });

    it('formats the 10-person minimum as REF 100,00', () => {
      expect(error400({ personas: 10, consumos: lineas(99.99) })).toBe(
        'El consumo minimo es REF 100,00 (REF 10,00 por persona)',
      );
    });

    it('sums several lines: 3.33 + 3.33 + 3.34 = 10.00 passes for 1 persona', () => {
      expect(
        validarConsumoExterno({
          personas: 1,
          consumos: lineas(3.33, 3.33, 3.34),
        }),
      ).toBe(1);
    });

    it('compares in cents: 1.2 + 7.6 + 1.2 passes although the float sum is 9.999999999999998', () => {
      // Guard: this is the case a float comparison would get wrong.
      expect(1.2 + 7.6 + 1.2).toBeLessThan(10);
      expect(
        validarConsumoExterno({ personas: 1, consumos: lineas(1.2, 7.6, 1.2) }),
      ).toBe(1);
    });

    it('passes above the minimum and returns personas', () => {
      expect(
        validarConsumoExterno({ personas: 3, consumos: lineas(12.5, 20, 7.5) }),
      ).toBe(3);
    });
  });
});
