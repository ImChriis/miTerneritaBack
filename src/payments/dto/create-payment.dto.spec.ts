// En la app lo carga Nest al arrancar; @Type lo necesita.
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate, ValidatorOptions } from 'class-validator';
import { CreatePaymentDto } from './create-payment.dto';

// Mismas opciones que el ValidationPipe global de main.ts.
const PIPE: ValidatorOptions = { whitelist: true, forbidNonWhitelisted: true };

/**
 * Lo que manda pages/payment para un evento con ticketera externa: multipart,
 * todo texto, consumos en JSON y sin items ni asientos (el comprobante es el
 * archivo y no pasa por el DTO).
 */
const CONSUMO_WEB = {
  idEvents: '7',
  banco: 'Banesco',
  referencia: '00123456',
  fechaTransferencia: '2026-12-07',
  consumos: JSON.stringify([
    { idFood: 1, cantidad: 2 },
    { idDrinks: 2, cantidad: 6 },
  ]),
  personas: '4',
};

async function parse(plano: Record<string, unknown>) {
  const dto = plainToInstance(CreatePaymentDto, plano);
  const errores = await validate(dto, PIPE);
  return { dto, errores };
}

describe('CreatePaymentDto: compra de consumo (ticketera externa)', () => {
  it('accepts the exact multipart payload of the web and converts personas to a number', async () => {
    const { dto, errores } = await parse(CONSUMO_WEB);
    expect(errores).toEqual([]);
    expect(dto.personas).toBe(4);
    expect(dto.idEvents).toBe(7);
    expect(dto.items).toBeUndefined();
    expect(dto.asientos).toBeUndefined();
    expect(
      dto.consumos?.map((c) => [c.idFood, c.idDrinks, c.cantidad]),
    ).toEqual([
      [1, undefined, 2],
      [undefined, 2, 6],
    ]);
  });

  it('accepts the JSON payload of the admin (registrar-pago) with numeric personas', async () => {
    const { dto, errores } = await parse({
      idEvents: 7,
      idUser: 3,
      banco: 'Efectivo',
      consumos: [{ idFood: 1, cantidad: 4 }],
      personas: 2,
    });
    expect(errores).toEqual([]);
    expect(dto.personas).toBe(2);
  });

  it('leaves personas undefined when it is not sent (normal events)', async () => {
    const { personas, ...sinPersonas } = CONSUMO_WEB;
    expect(personas).toBe('4');
    const { dto, errores } = await parse(sinPersonas);
    expect(errores).toEqual([]);
    expect(dto.personas).toBeUndefined();
  });

  it.each([
    ['0', 'min'],
    ['11', 'max'],
    ['1.5', 'isInt'],
    ['abc', 'isInt'],
    ['', 'min'],
  ])('rejects personas = %j (%s)', async (valor, regla) => {
    const { errores } = await parse({ ...CONSUMO_WEB, personas: valor });
    const error = errores.find((e) => e.property === 'personas');
    expect(error?.constraints).toHaveProperty(regla);
  });

  it('rejects fields the DTO does not declare (forbidNonWhitelisted)', async () => {
    const { errores } = await parse({ ...CONSUMO_WEB, consumoMinimo: '40' });
    expect(errores.map((e) => e.property)).toEqual(['consumoMinimo']);
  });
});
