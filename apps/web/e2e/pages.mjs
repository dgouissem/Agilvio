/** Pages the browser checks scan, signed in as the dev seed's alice (Acme Bank). */
const PROJECT = '/projects/b70d5305-430e-4ab7-943d-bbc405b9b705';
export const PAGES = [
  '/',
  PROJECT,
  `${PROJECT}/items/c8ceb382-b3ef-4655-83b8-761160382409`, // BR-0001, a draft
  `${PROJECT}/items/ee1a10e8-739e-449e-935c-b5dc7aad7b9d`, // FE-0001, approved
  `${PROJECT}/items/618a1d54-1cb5-47ed-850e-59a1d034b551`, // US-0001, a story
  '/my-work',
  '/search',
  '/help',
  '/approval-rules',
  '/audit',
  '/settings',
  `${PROJECT}/azure-devops`, // Azure DevOps mapping (stand-in organisation)
  `${PROJECT}/azure-devops/sync`, // Azure DevOps sync status
  `${PROJECT}/github`, // GitHub repository and folder (stand-in GitHub)
];
