import { validateRequest } from "@dokploy/server/lib/auth";
import { createServerSideHelpers } from "@trpc/react-query/server";
import { Rocket } from "lucide-react";
import type { GetServerSidePropsContext } from "next";
import type { ReactElement } from "react";
import superjson from "superjson";
import { EasyDeployWizard } from "@/components/dashboard/project/easy-deploy-wizard";
import { DashboardLayout } from "@/components/layouts/dashboard-layout";
import { BreadcrumbSidebar } from "@/components/shared/breadcrumb-sidebar";
import { Card } from "@/components/ui/card";
import { appRouter } from "@/server/api/root";

const EasyDeployPage = () => {
	return (
		<>
			<BreadcrumbSidebar
				list={[{ name: "Easy Deploy", href: "/dashboard/deploy" }]}
			/>
			<div className="w-full">
				<Card className="h-full bg-sidebar p-2.5 rounded-xl min-h-[85vh]">
					<div className="rounded-xl bg-background shadow-md p-6 sm:p-10 flex flex-col gap-8 h-full">
						<div className="text-center max-w-xl mx-auto flex flex-col items-center gap-2">
							<div className="size-11 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
								<Rocket className="size-6" />
							</div>
							<h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">
								Easy Deploy
							</h1>
							<p className="text-sm text-muted-foreground">
								Put your website or app online in 2 simple steps — no server setup or technical knowledge required.
							</p>
						</div>

						<EasyDeployWizard />
					</div>
				</Card>
			</div>
		</>
	);
};

export default EasyDeployPage;

EasyDeployPage.getLayout = (page: ReactElement) => {
	return <DashboardLayout metaName="Easy Deploy">{page}</DashboardLayout>;
};

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	const { req, res } = ctx;
	const { user, session } = await validateRequest(req);

	if (!user) {
		return {
			redirect: {
				permanent: false,
				destination: "/",
			},
		};
	}

	const helpers = createServerSideHelpers({
		router: appRouter,
		ctx: {
			req: req as any,
			res: res as any,
			db: null as any,
			session: session as any,
			user: user as any,
		},
		transformer: superjson,
	});

	await helpers.settings.isCloud.prefetch();
	await helpers.user.get.prefetch();
	await helpers.project.all.prefetch();

	return {
		props: {
			trpcState: helpers.dehydrate(),
		},
	};
}
