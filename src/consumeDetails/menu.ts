import { Food } from '../food/entities/food.entity';
import { Drink } from '../drinks/entities/drink.entity';

/**
 * Cuando se puede pre-ordenar un producto. Es la unica definicion: la usan el
 * menu que ve el cliente (GET /events/:id/menu) y la compra, para que nunca se
 * pueda comprar algo que el menu no ofrece.
 *
 * - status: lo cambia el admin para marcarlo agotado o no disponible.
 * - activo: 0 cuando el admin lo borra. No se borra la fila porque las
 *   facturas de compras anteriores siguen apuntando a ella.
 */
export const PRODUCTO_DISPONIBLE = { status: 1, activo: 1 } as const;

export const productoDisponible = (producto: Food | Drink) =>
  producto.status === PRODUCTO_DISPONIBLE.status &&
  producto.activo === PRODUCTO_DISPONIBLE.activo;

/**
 * Botellas con acceso General (drinks.personas): apagado por ahora, a pedido
 * del usuario (2026-11-10). En false las botellas no suman entradas y
 * `personas` se ignora en el menu, la compra y la correccion del admin.
 */
export const ACCESO_POR_BOTELLA = false;

/** Personas a las que da acceso la botella; 0 si no tiene o si esta apagado. */
export const personasConAcceso = (drink?: Drink | null): number =>
  ACCESO_POR_BOTELLA ? (drink?.personas ?? 0) : 0;

/** Consumo minimo (USD/REF) por persona en eventos con ticketera externa. */
export const CONSUMO_MINIMO_POR_PERSONA = 10;

/** Una tarjeta del menu: lo justo para pintarla y anadirla al carrito. */
export interface ProductoMenu {
  /**
   * Solo viene uno de los dos. Al pagar se copia tal cual en `consumos`:
   * { idFood, cantidad } o { idDrinks, cantidad }.
   */
  idFood?: number;
  idDrinks?: number;
  nombre: string;
  /** Descripcion corta o variante; null si no tiene. */
  descripcion: string | null;
  precioUsd: number;
  /** Archivo en /assets/img; null si no tiene foto. */
  imagen: string | null;
  /** Botellas: personas a las que da acceso General. 0 = no incluye acceso. */
  personas: number;
}

export interface SeccionMenu {
  nombre: string;
  productos: ProductoMenu[];
}

/** Lo que el cliente puede pre-ordenar en un evento. */
export interface MenuEvento {
  idEvents: number;
  /** El admin activo el consumo para este evento. */
  consumo: boolean;
  /** 'Comidas' y luego una por categoria de bebida, sin secciones vacias. */
  secciones: SeccionMenu[];
  /** USD por persona que exige la compra; 0 = sin minimo (evento normal). */
  minimoPorPersona: number;
  /** Con valor, la entrada se compra alli y aqui solo el consumo. */
  ticketeraUrl: string | null;
}
