import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PROJECT_RISK_STATUSES } from "@shared/project-management";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { projectApi } from "@/lib/project-management-api";
import { formatDateDisplay, formatDateTime } from "@/lib/date-utils";
import type { ProjectRiskRecord, ProjectRiskStatus } from "@/types/project-management";

interface RiskReview {
  id: string;
  reviewerName: string;
  completedAt: string;
  probability: number;
  impact: number;
  residualProbability: number | null;
  residualImpact: number | null;
  status: string;
  mitigationStrategy: string | null;
  contingencyPlan: string | null;
  nextReviewDate: string | null;
}

export function ProjectRiskReviewDialog({ projectId, risk, complete, onClose, onSaved }: {
  projectId: string;
  risk: ProjectRiskRecord;
  complete: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [completing, setCompleting] = useState(complete);
  const [status, setStatus] = useState(risk.status);
  const [reviewDate, setReviewDate] = useState(risk.reviewDate ?? "");
  const [residualProbability, setResidualProbability] = useState(risk.residualProbability ?? null);
  const [residualImpact, setResidualImpact] = useState(risk.residualImpact ?? null);
  const [mitigationStrategy, setMitigationStrategy] = useState(risk.mitigationStrategy ?? "");
  const [contingencyPlan, setContingencyPlan] = useState(risk.contingencyPlan ?? "");
  const endpoint = `/api/projects/${projectId}/risks/${risk.id}/reviews`;
  const history = useQuery<RiskReview[]>({
    queryKey: [endpoint],
    queryFn: () => projectApi(endpoint),
  });
  const save = useMutation({
    mutationFn: () => projectApi(endpoint, {
      method: "POST",
      body: JSON.stringify({ status, reviewDate: reviewDate || null, residualProbability, residualImpact, mitigationStrategy, contingencyPlan }),
    }),
    onSuccess: async () => {
      setCompleting(false);
      await Promise.all([queryClient.invalidateQueries({ queryKey: [endpoint] }), onSaved()]);
      toast({ title: "Risk review completed", description: "The reviewer and exposure at completion have been recorded." });
    },
    onError: error => toast({ title: "Could not complete review", description: error.message, variant: "destructive" }),
  });
  return <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose(); }}>
    <DialogContent className="max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{completing ? "Complete risk review" : "Risk review history"}</DialogTitle>
        <DialogDescription>{risk.title}. Completed reviews preserve the exposure recorded at that time. Changing a review date alone does not complete a review.</DialogDescription>
      </DialogHeader>
      {completing && <form className="space-y-4" onSubmit={event => { event.preventDefault(); save.mutate(); }}>
        <p className="text-sm">Current inherent exposure: {risk.probability} × {risk.impact} = {risk.probability * risk.impact}. The saved inherent ratings will be captured when you complete this review.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="complete-risk-status">Review outcome</Label><Select value={status} onValueChange={value => setStatus(value as ProjectRiskStatus)}><SelectTrigger id="complete-risk-status" className="min-h-11"><SelectValue /></SelectTrigger><SelectContent>{PROJECT_RISK_STATUSES.map(item => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-1"><Label htmlFor="complete-risk-date">Next review date</Label><DateInput id="complete-risk-date" className="min-h-11" value={reviewDate} onChange={setReviewDate} /></div>
          <ResidualRating label="Residual probability" value={residualProbability} onChange={setResidualProbability} />
          <ResidualRating label="Residual impact" value={residualImpact} onChange={setResidualImpact} />
        </div>
        <div className="space-y-1"><Label htmlFor="complete-risk-mitigation">Mitigation strategy</Label><Textarea id="complete-risk-mitigation" maxLength={10000} value={mitigationStrategy} onChange={event => setMitigationStrategy(event.target.value)} /></div>
        <div className="space-y-1"><Label htmlFor="complete-risk-contingency">Contingency plan</Label><Textarea id="complete-risk-contingency" maxLength={10000} value={contingencyPlan} onChange={event => setContingencyPlan(event.target.value)} /></div>
        <p className="text-xs text-muted-foreground">Your name and the completion time are recorded automatically. This creates a permanent review entry.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button><Button type="submit" disabled={save.isPending}>{save.isPending ? "Completing…" : "Complete review"}</Button></div>
      </form>}
      <section aria-label="Completed risk reviews" className="space-y-3">
        <h3 className="font-medium">Completed reviews</h3>
        {history.isLoading && <p role="status" className="text-sm text-muted-foreground">Loading review history…</p>}
        {history.isError && <div role="alert" className="space-y-2 text-sm text-rose-700"><p>Could not load review history. {history.error.message}</p><Button variant="outline" onClick={() => history.refetch()}>Retry</Button></div>}
        {history.isSuccess && !history.data.length && <p className="text-sm text-muted-foreground">No completed reviews recorded. Scheduled dates and earlier risk edits are not completed reviews.</p>}
        {history.data?.map(review => <article key={review.id} className="space-y-2 rounded-lg border p-3 text-sm">
          <p className="font-medium">Completed {formatDateTime(review.completedAt)} by {review.reviewerName}</p>
          <p>Outcome: {review.status}</p>
          <p>Inherent exposure: {review.probability} × {review.impact} = {review.probability * review.impact}</p>
          <p>Residual exposure: {review.residualProbability != null && review.residualImpact != null
            ? `${review.residualProbability} × ${review.residualImpact} = ${review.residualProbability * review.residualImpact}`
            : "Not assessed"}</p>
          <p className="whitespace-pre-wrap break-words">Mitigation: {review.mitigationStrategy || "Not recorded"}</p>
          <p className="whitespace-pre-wrap break-words">Contingency: {review.contingencyPlan || "Not recorded"}</p>
          <p>Next review: {review.nextReviewDate ? formatDateDisplay(review.nextReviewDate) : "Not scheduled"}</p>
        </article>)}
      </section>
    </DialogContent>
  </Dialog>;
}

function ResidualRating({ label, value, onChange }: { label: string; value: number | null; onChange: (value: number | null) => void }) {
  const id = `complete-${label.toLowerCase().replaceAll(" ", "-")}`;
  return <div className="space-y-1"><Label htmlFor={id}>{label}</Label><Select value={value == null ? "none" : String(value)} onValueChange={next => onChange(next === "none" ? null : Number(next))}><SelectTrigger id={id} className="min-h-11"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="none">Not assessed</SelectItem>{[1, 2, 3, 4, 5].map(rating => <SelectItem key={rating} value={String(rating)}>{rating}</SelectItem>)}</SelectContent></Select></div>;
}
