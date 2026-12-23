import {
  RNPackage,
} from '@rnoh/react-native-openharmony/ts';
import { createPushyTurboModuleFactoryMap } from './PushyPackageFactory';

/**
 * @deprecated Import `PushyPackage` from 'pushy' in an .ets file instead: RNOH
 * deprecated the `RNPackage` base class in favor of `RNOHPackage`, which only
 * .ets files can import. Kept for hosts whose package factory is a .ts file.
 */
export class PushyPackage extends RNPackage {
  override getUITurboModuleFactoryByNameMap() {
    return createPushyTurboModuleFactoryMap();
  }
}
