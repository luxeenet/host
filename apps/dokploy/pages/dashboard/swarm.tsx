import type { GetServerSidePropsContext } from "next";

export default function RedirectToHome() {
	return null;
}

export async function getServerSideProps(_ctx: GetServerSidePropsContext) {
	return {
		redirect: {
			permanent: false,
			destination: "/dashboard/home",
		},
	};
}
