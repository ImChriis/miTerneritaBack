import { DataSource, Repository } from 'typeorm';
import { ConsumeDetailsService } from './consumeDetails.service';
import { ConsumeDetails } from './entities/consumeDetail.entity';
import { CONSUMO_MINIMO_POR_PERSONA } from './menu';
import { Event } from '../events/entities/event.entity';
import { Food } from '../food/entities/food.entity';
import { Drink } from '../drinks/entities/drink.entity';
import { Payment } from '../payments/entities/payment.entity';

const URL_TICKETERA = 'https://tickets.example.com/evento/7';

function crearServicio(event: Partial<Event> | null) {
  const repos = new Map<unknown, unknown>([
    [Event, { findOne: () => Promise.resolve(event) }],
    [
      Food,
      {
        find: () =>
          Promise.resolve([
            {
              idFood: 1,
              description: 'Tequenos',
              detalle: null,
              price: '12.00',
              image: null,
            },
          ]),
      },
    ],
    [
      Drink,
      {
        find: () =>
          Promise.resolve([
            {
              idDrinks: 2,
              description: 'Cerveza',
              detalle: 'Tercio',
              price: '3.50',
              image: null,
              categoria: 'Con alcohol',
              personas: 6,
            },
          ]),
      },
    ],
  ]);
  const dataSource = {
    getRepository: (e: unknown) => repos.get(e),
  } as unknown as DataSource;
  return new ConsumeDetailsService(
    {} as Repository<ConsumeDetails>,
    {} as Repository<Payment>,
    dataSource,
  );
}

describe('ConsumeDetailsService.menuDelEvento', () => {
  it('sets the REF 10 per-person minimum and the ticketera URL for an external event', async () => {
    const menu = await crearServicio({
      idEvents: 7,
      consumo: 1,
      ticketeraUrl: URL_TICKETERA,
    }).menuDelEvento(7);

    expect(CONSUMO_MINIMO_POR_PERSONA).toBe(10);
    expect(menu).toMatchObject({
      idEvents: 7,
      consumo: true,
      minimoPorPersona: 10,
      ticketeraUrl: URL_TICKETERA,
    });
    expect(menu.secciones.map((s) => s.nombre)).toEqual([
      'Comidas',
      'Con alcohol',
    ]);
    expect(menu.secciones[1].productos[0]).toMatchObject({
      idDrinks: 2,
      precioUsd: 3.5,
      personas: 0, // ACCESO_POR_BOTELLA apagado
    });
  });

  it('has no minimum and ticketeraUrl null for a normal event', async () => {
    const menu = await crearServicio({
      idEvents: 7,
      consumo: 1,
      ticketeraUrl: null,
    }).menuDelEvento(7);
    expect(menu).toMatchObject({
      consumo: true,
      minimoPorPersona: 0,
      ticketeraUrl: null,
    });
  });

  it('still reports the ticketera and minimum when the event has consumo off', async () => {
    const menu = await crearServicio({
      idEvents: 7,
      consumo: 0,
      ticketeraUrl: URL_TICKETERA,
    }).menuDelEvento(7);
    expect(menu).toEqual({
      idEvents: 7,
      consumo: false,
      secciones: [],
      minimoPorPersona: 10,
      ticketeraUrl: URL_TICKETERA,
    });
  });

  it('answers 404 for an unknown event', async () => {
    await expect(crearServicio(null).menuDelEvento(99)).rejects.toThrow(
      'Evento no encontrado',
    );
  });
});
