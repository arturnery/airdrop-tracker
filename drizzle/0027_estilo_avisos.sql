CREATE TABLE "rascunhos_aviso" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"anuncio" text NOT NULL,
	"sugestao" jsonb NOT NULL,
	"modelo" text,
	"nota" text,
	"comentario" text,
	"aviso_id" uuid,
	"criado_por" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "regras_estilo_aviso" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"texto" text NOT NULL,
	"criado_por" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rascunhos_aviso" ADD CONSTRAINT "rascunhos_aviso_aviso_id_avisos_id_fk" FOREIGN KEY ("aviso_id") REFERENCES "public"."avisos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rascunhos_aviso" ADD CONSTRAINT "rascunhos_aviso_criado_por_users_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "regras_estilo_aviso" ADD CONSTRAINT "regras_estilo_aviso_criado_por_users_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rascunhos_aviso_aviso_idx" ON "rascunhos_aviso" USING btree ("aviso_id");