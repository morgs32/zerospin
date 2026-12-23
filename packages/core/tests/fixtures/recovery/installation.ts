import type {
  IAggregateNodeDelivery,
  IServiceNodeDelivery,
} from '@zerospin/core/Node/types';
import type { IInstalledNodeView } from '@zerospin/core/Node/validateNodeDelivery';

/** A subscription resolves after its snapshot. Wait for each subsequent installation separately. */
export function observeInstallation<
  DELIVERY extends IAggregateNodeDelivery | IServiceNodeDelivery,
>(
  install: (input: {
    delivery: DELIVERY;
    installed: IInstalledNodeView<DELIVERY> | undefined;
  }) => IInstalledNodeView<DELIVERY> | 'gap',
) {
  let installed: IInstalledNodeView<DELIVERY> | undefined;
  let next = Promise.withResolvers<DELIVERY>();
  return {
    async view(delivery: DELIVERY) {
      try {
        const result = install({ delivery, installed });
        if (result === 'gap') throw new Error('Unexpected installation gap');
        if (installed) next.resolve(delivery);
        installed = result;
      } catch (error) {
        if (installed) next.reject(error);
        throw error;
      }
    },
    async next() {
      const delivery = await next.promise;
      next = Promise.withResolvers<DELIVERY>();
      return delivery;
    },
  };
}
