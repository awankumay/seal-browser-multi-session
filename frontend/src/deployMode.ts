import { createContext, useContext } from 'react';
import type { DeployMode } from '@seal-msb/shared';

/** single: self-hosted admin. saas: customer accounts with package slots. */
export const DeployModeContext = createContext<DeployMode>('single');
export const useDeployMode = () => useContext(DeployModeContext);
