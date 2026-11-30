/** As contas do banco descartável dos testes de ponta a ponta. Senhas públicas de propósito. */
export const CONTAS = {
  admin: { email: "admin@e2e.example.com", nome: "Admin E2E", senha: "e2e-senha-admin", papel: "admin" as const },
  membro: { email: "membro@e2e.example.com", nome: "Membro E2E", senha: "e2e-senha-membro", papel: "membro" as const },
};
