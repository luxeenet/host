import { standardSchemaResolver as zodResolver } from "@hookform/resolvers/standard-schema";
import {
	CheckCircle2,
	ChevronDown,
	ChevronUp,
	Cpu,
	FileArchive,
	Loader2,
	Rocket,
	Sparkles,
	TrashIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dropzone } from "@/components/ui/dropzone";
import {
	Form,
	FormControl,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { api, type RouterOutputs } from "@/utils/api";
import { type UploadFile, uploadFileSchema } from "@/utils/schema";

interface Props {
	applicationId: string;
}

type ZipInspection = RouterOutputs["aiIntelligence"]["inspectZipUpload"];

export const SaveDragNDrop = ({ applicationId }: Props) => {
	const { data, refetch } = api.application.one.useQuery({ applicationId });
	const [inspection, setInspection] = useState<ZipInspection | null>(null);
	const [showAdvanced, setShowAdvanced] = useState(false);

	const { mutateAsync: dropDeploy, isPending: isDeploying } =
		api.application.dropDeployment.useMutation();
	const { mutateAsync: inspectZip, isPending: isInspecting } =
		api.aiIntelligence.inspectZipUpload.useMutation();
	const { mutateAsync: saveBuildType } =
		api.application.saveBuildType.useMutation();
	const { mutateAsync: updateApp } = api.application.update.useMutation();

	const form = useForm({
		defaultValues: {},
		resolver: zodResolver(uploadFileSchema),
	});

	useEffect(() => {
		if (data) {
			form.reset({
				dropBuildPath: data.dropBuildPath || "",
			});
		}
	}, [data, form, form.reset, form.formState.isSubmitSuccessful]);
	const zip = form.watch("zip");

	const handleFilePicked = async (file: File | null | undefined) => {
		setInspection(null);
		if (!file) return;
		try {
			const fd = new FormData();
			fd.append("applicationId", applicationId);
			fd.append("zip", file);
			const result = await inspectZip(fd);
			setInspection(result);
			if (
				result.suggestedDropBuildPath &&
				result.suggestedDropBuildPath !== "."
			) {
				form.setValue("dropBuildPath", result.suggestedDropBuildPath);
			}
			if (result.primaryComponent) {
				toast.success(
					`Detected ${result.primaryComponent.framework} (${result.primaryComponent.role})`,
				);
			}
		} catch (err) {
			// Non-fatal: customer can still deploy even if pre-inspection fails
			console.warn("[SaveDragNDrop] ZIP pre-inspection skipped:", err);
		}
	};

	const onSubmit = async (values: UploadFile) => {
		try {
			if (inspection) {
				try {
					await saveBuildType({
						applicationId,
						buildType: inspection.suggestedBuildType,
						publishDirectory: inspection.suggestedPublishDirectory || null,
						dockerfile:
							inspection.suggestedBuildType === "dockerfile"
								? "Dockerfile"
								: null,
						dockerContextPath: null,
						dockerBuildStage: null,
						herokuVersion: null,
						railpackVersion: null,
						isStaticSpa: inspection.suggestedBuildType === "static",
					});
					if (
						inspection.suggestedBuildCommand ||
						inspection.suggestedStartCommand
					) {
						await updateApp({
							applicationId,
							...(inspection.suggestedBuildCommand
								? { buildCommand: inspection.suggestedBuildCommand }
								: {}),
							...(inspection.suggestedStartCommand
								? { startCommand: inspection.suggestedStartCommand }
								: {}),
						});
					}
				} catch {
					// If plan limits a specific builder, continue with existing app buildType
				}
			}

			const formData = new FormData();
			formData.append("zip", values.zip);
			formData.append("applicationId", applicationId);
			if (values.dropBuildPath) {
				formData.append("dropBuildPath", values.dropBuildPath);
			}

			await dropDeploy(formData);
			toast.success("ZIP uploaded & deployment started!");
			await refetch();
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : "Error saving the deployment",
			);
		}
	};

	return (
		<Form {...form}>
			<form
				onSubmit={form.handleSubmit(onSubmit)}
				className="flex flex-col gap-5"
			>
				<FormField
					control={form.control}
					name="zip"
					render={({ field }) => (
						<FormItem className="w-full">
							<FormLabel className="text-sm font-semibold">
								1. Upload Project Archive (.zip)
							</FormLabel>
							<FormControl>
								<Dropzone
									{...field}
									dropMessage="Drag & drop your project .zip here, or click to browse"
									accept=".zip"
									onChange={(e) => {
										const file =
											e instanceof FileList ? e[0] : (e as File | null);
										field.onChange(file);
										void handleFilePicked(file);
									}}
								/>
							</FormControl>
							<FormMessage />
							{zip instanceof File && (
								<div className="flex items-center justify-between rounded-lg border bg-muted/40 px-3 py-2 text-xs">
									<div className="flex items-center gap-2 min-w-0">
										<FileArchive className="size-4 text-primary shrink-0" />
										<span className="font-medium truncate">{zip.name}</span>
										<span className="text-muted-foreground shrink-0">
											({(zip.size / 1024).toFixed(1)} KB)
										</span>
									</div>
									<Button
										type="button"
										size="icon"
										variant="ghost"
										onClick={() => {
											field.onChange(null);
											setInspection(null);
										}}
									>
										<TrashIcon className="w-4 h-4 text-muted-foreground" />
									</Button>
								</div>
							)}
						</FormItem>
					)}
				/>

				{/* Auto-Detection Status */}
				{isInspecting && (
					<div className="rounded-xl border bg-muted/30 p-4 flex items-center gap-3 text-sm">
						<Loader2 className="size-4 animate-spin text-primary shrink-0" />
						<div>
							<p className="font-medium">Analyzing your project...</p>
							<p className="text-xs text-muted-foreground">
								Detecting framework, build commands, ports, and environment variables.
							</p>
						</div>
					</div>
				)}

				{inspection && (
					<div className="rounded-xl border border-primary/30 bg-primary/5 p-4 space-y-3">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div className="flex items-center gap-2">
								<Sparkles className="size-4 text-primary" />
								<span className="font-semibold text-sm">
									Auto-Detected Application
								</span>
							</div>
							<Badge variant="secondary">
								{inspection.discovery.overallConfidence}% Confident
							</Badge>
						</div>

						{inspection.primaryComponent && (
							<div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
								<div className="rounded-lg border bg-background p-2.5">
									<div className="text-muted-foreground">Framework</div>
									<div className="font-semibold mt-0.5 flex items-center gap-1">
										<Cpu className="size-3 text-primary" />
										{inspection.primaryComponent.framework}
									</div>
								</div>
								<div className="rounded-lg border bg-background p-2.5">
									<div className="text-muted-foreground">Type</div>
									<div className="font-semibold mt-0.5 capitalize">
										{inspection.primaryComponent.role}
									</div>
								</div>
								<div className="rounded-lg border bg-background p-2.5">
									<div className="text-muted-foreground">Build Strategy</div>
									<div className="font-semibold mt-0.5">
										{inspection.suggestedBuildType}
									</div>
								</div>
								<div className="rounded-lg border bg-background p-2.5">
									<div className="text-muted-foreground">Port / Routing</div>
									<div className="font-semibold mt-0.5">
										{inspection.primaryComponent.requiresPublicPort
											? `Port ${inspection.suggestedPort ?? 3000}`
											: "Worker / Internal"}
									</div>
								</div>
							</div>
						)}

						{inspection.discovery.aiSummary && (
							<p className="text-xs text-muted-foreground">
								{inspection.discovery.aiSummary}
							</p>
						)}

						{inspection.discovery.detectedEnvVars.filter((e) => e.required)
							.length > 0 && (
							<div className="text-xs text-amber-600 dark:text-amber-400 flex items-start gap-1.5">
								<CheckCircle2 className="size-3.5 mt-0.5 shrink-0" />
								<span>
									Detected env variables:{" "}
									{inspection.discovery.detectedEnvVars
										.filter((e) => e.required)
										.map((e) => e.name)
										.join(", ")}
									. Make sure to set these in the Environment tab.
								</span>
							</div>
						)}
					</div>
				)}

				{/* Collapsible Advanced Build Path */}
				<div>
					<button
						type="button"
						onClick={() => setShowAdvanced((v) => !v)}
						className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
					>
						{showAdvanced ? (
							<ChevronUp className="size-3.5" />
						) : (
							<ChevronDown className="size-3.5" />
						)}
						Advanced ZIP Options (Build Path)
					</button>

					{showAdvanced && (
						<div className="mt-3">
							<FormField
								control={form.control}
								name="dropBuildPath"
								render={({ field }) => (
									<FormItem className="w-full">
										<FormLabel className="text-xs">
											Build Path inside ZIP (auto-detected)
										</FormLabel>
										<FormControl>
											<Input {...field} placeholder="./ or ./my-app" />
										</FormControl>
										<FormMessage />
									</FormItem>
								)}
							/>
						</div>
					)}
				</div>

				<div className="flex flex-row justify-end">
					<Button
						type="submit"
						size="lg"
						className="w-full sm:w-auto font-semibold"
						isLoading={isDeploying}
						disabled={!zip || isDeploying || isInspecting}
					>
						<Rocket className="mr-2 size-4" />
						{inspection
							? "Auto-Configure & Deploy App"
							: "Upload & Deploy App"}
					</Button>
				</div>
			</form>
		</Form>
	);
};
