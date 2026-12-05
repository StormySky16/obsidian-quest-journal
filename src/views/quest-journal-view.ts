import { App, ItemView, WorkspaceLeaf, setIcon, Notice } from 'obsidian';
import { Quest, QuestType, QuestStatus } from '../models/quest';
import {
	loadQuests,
	migrateQuestObjectiveIds,
	setQuestObjectiveCompletion,
	setQuestStatus,
} from '../services/quest-repository';
import { Objective } from '../models/objective';
import {
	countObjectives,
	isEffectivelyCompleted,
} from '../engine/objective-engine';
import { getQuestEditState } from '../engine/quest-edit-readiness';
import {
	getQuestDisplayStatus,
	QuestDisplayStatus,
} from '../engine/quest-engine';
import QuestJournalPlugin from '../main';

export const VIEW_TYPE = 'quest-journal-view';

type JournalTab = 'all' | 'main' | 'side' | 'selected';

const QUEST_STATUS_ICONS: Record<QuestDisplayStatus, string> = {
	available: 'circle',
	'in-progress': 'circle-dot',
	paused: 'pause-circle',
	completed: 'check-circle-2',
};

const QUEST_STATUS_LABELS: Record<QuestDisplayStatus, string> = {
	available: 'Available',
	'in-progress': 'In progress',
	paused: 'Paused',
	completed: 'Completed',
};

export class QuestJournalView extends ItemView {
	private quests: Quest[] = [];
	private activeTab: JournalTab = 'all';
	private selectedPath: string | null = null;
	private showingDetail = false;
	private objectiveExpansionOverrides = new Map<string, boolean>();
	private expandedStatusQuestPath: string | null = null;
	private layoutContainer!: HTMLElement;
	private listContainer!: HTMLElement;
	private detailContainer!: HTMLElement;
	private tabButtons = new Map<JournalTab, HTMLButtonElement>();
	private isOpen: boolean = false;
	private viewGeneration = 0;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: QuestJournalPlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'Quest journal';
	}

	getIcon(): string {
		return 'book-open';
	}

	getApp(): App {
		return this.app;
	}

	async onOpen(): Promise<void> {
		this.initalizeLayout();
		this.viewGeneration++;
		this.isOpen = true;
		await this.refresh();
	}

	async onClose(): Promise<void> {
		this.isOpen = false;
		this.viewGeneration++;
	}

	async refresh(): Promise<void> {
		//console.debug('Quest Journal: refresh', performance.now());
		if (!this.isOpen) return;

		const generation = this.viewGeneration;

		const quests = await loadQuests(this.app);

		if (!this.isOpen || generation !== this.viewGeneration) return;

		this.quests = quests;

		if (
			!this.quests.some((quest) => quest.file.path === this.selectedPath)
		) {
			this.selectedPath = this.quests[0]?.file.path ?? null;
			this.expandedStatusQuestPath = null;
		}
		this.render();
	}

	private renderObjectiveText(container: HTMLElement, text: string): void {
		const commentPattern = /<!--[\s\S]*?-->|<!--.*$/g;

		let lastIndex = 0;

		for (const match of text.matchAll(commentPattern)) {
			const index = match.index;
			const comment = match[0];

			if (index > lastIndex) {
				container.createSpan({ text: text.slice(lastIndex, index) });
			}

			const isMalformedId = /<!--\s*qj:id\b/i.test(comment);

			container.createSpan({
				cls: isMalformedId
					? 'quest-objective-comment is-malformed'
					: 'quest-objective-comment',
				text: comment,
			});

			lastIndex = index + comment.length;
		}

		if (lastIndex < text.length) {
			container.createSpan({ text: text.slice(lastIndex) });
		}
	}

	private renderObjectives(
		container: HTMLElement,
		objectives: Objective[],
		quest: Quest,
	): void {
		for (const objective of objectives) {
			const item = container.createDiv({ cls: 'quest-objective-item' });

			const row = item.createDiv({ cls: 'quest-objective' });

			const hasChildren = objective.children.length > 0;

			const checkbox = row.createEl('input', {
				type: 'checkbox',
			});

			const canEdit =
				getQuestEditState(quest) === 'ready' &&
				objective.id !== undefined;

			const automaticallyCompleted =
				!objective.completed && isEffectivelyCompleted(objective);

			checkbox.disabled = !canEdit;
			checkbox.checked = isEffectivelyCompleted(objective);

			checkbox.toggleClass(
				'quest-objective-auto-completed',
				automaticallyCompleted,
			);

			if (canEdit) {
				checkbox.addEventListener('change', () => {
					const manuallyCompleted = automaticallyCompleted
						? true
						: checkbox.checked;
					void this.updateQuestObjectiveCompletion(
						quest,
						objective,
						checkbox,
						manuallyCompleted,
					);
				});
			}

			this.renderObjectiveText(row, objective.text);

			if (hasChildren) {
				let expanded =
					(objective.id !== undefined
						? this.objectiveExpansionOverrides.get(objective.id)
						: undefined) ?? !isEffectivelyCompleted(objective);

				const toggleButton = row.createEl('button', {
					cls: 'quest-objective-toggle clickable-icon',
					attr: {
						'aria-label': 'Toggle subobjectives',
						'aria-expanded': String(expanded),
					},
				});

				setIcon(
					toggleButton,
					expanded ? 'chevron-down' : 'chevron-right',
				);

				const childContainer = item.createDiv({
					cls: 'quest-objective-children',
				});

				this.renderObjectives(
					childContainer,
					objective.children,
					quest,
				);

				childContainer.hidden = !expanded;

				const button = toggleButton;
				button.addEventListener('click', () => {
					expanded = !expanded;

					if (objective.id !== undefined) {
						this.objectiveExpansionOverrides.set(
							objective.id,
							expanded,
						);
					}

					childContainer.hidden = !expanded;

					setIcon(
						button,
						expanded ? 'chevron-down' : 'chevron-right',
					);

					button.setAttr('aria-expanded', String(expanded));
				});
			}
		}
	}

	private async updateQuestObjectiveCompletion(
		quest: Quest,
		objective: Objective,
		checkbox: HTMLInputElement,
		manuallyCompleted: boolean,
	): Promise<void> {
		if (!objective.id) return;

		checkbox.disabled = true;

		try {
			await setQuestObjectiveCompletion(
				this.app,
				quest.file,
				objective.id,
				manuallyCompleted,
			);
		} catch (error) {
			console.error('Quest Journal: Objective completion failed', error);

			new Notice(
				'Unable to update objective completion. Check the console for details.',
			);

			checkbox.checked = isEffectivelyCompleted(objective);
			checkbox.disabled = false;
		}
	}

	private async updateQuestStatus(
		quest: Quest,
		status: QuestStatus,
		selector: HTMLSelectElement,
	): Promise<void> {
		if (quest.status === status) return;

		selector.disabled = true;

		try {
			await setQuestStatus(this.app, quest.file, status);
		} catch (error) {
			console.error('Quest Journal: Quest status update failed', error);

			new Notice(
				'Unable to update quest status. Check the console for details.',
			);

			selector.value = quest.status;
			selector.disabled = false;
		}
	}

	private getVisibleQuests(): Quest[] {
		return this.quests
			.filter((quest) => {
				if (this.activeTab === 'all') return true;
				if (this.activeTab === 'selected') {
					return quest.selected;
				}
				return quest.type === this.activeTab;
			})
			.sort((a, b) => {
				if (a.selected && !b.selected) {
					return -1;
				}
				if (b.selected && !a.selected) {
					return 1;
				}
				return a.title.localeCompare(b.title);
			});
	}

	private async approveObjectiveMigration(
		quest: Quest,
		button: HTMLButtonElement,
	): Promise<void> {
		button.disabled = true;
		button.setText('Updating...');

		try {
			await migrateQuestObjectiveIds(this.app, quest.file);
			await this.refresh();

			new Notice('Quest objectives updated successfully.');
		} catch (error) {
			console.error('Quest Journal: Objective migration failed', error);

			new Notice(
				`Unable to update objective IDs. Check the console for details.`,
			);

			try {
				await this.refresh();
			} catch (refreshError) {
				console.error(
					'Quest Journal: Failed to refresh after migration error',
					refreshError,
				);

				button.disabled = false;
				button.setText('Update and enable editing');
			}
		}
	}

	private initalizeLayout(): void {
		const root = this.containerEl;

		root.empty();
		root.addClass('quest-journal');

		this.renderHeader(root);

		const tabsContainer = root.createDiv({ cls: 'quest-tabs' });

		this.initializeTabs(tabsContainer);

		this.layoutContainer = root.createDiv({ cls: 'quest-layout' });

		this.listContainer = this.layoutContainer.createDiv({
			cls: 'quest-list',
		});

		this.detailContainer = this.layoutContainer.createDiv({
			cls: 'quest-detail',
		});
	}

	private initializeTabs(container: HTMLElement): void {
		this.tabButtons.clear();

		const tabNames: { id: JournalTab; label: string }[] = [
			{ id: 'all', label: 'All' },
			{ id: 'main', label: 'Main' },
			{ id: 'side', label: 'Side' },
			{ id: 'selected', label: 'Selected' },
		];

		for (const tab of tabNames) {
			const button = container.createEl('button', {
				text: tab.label,
			});

			this.tabButtons.set(tab.id, button);

			button.addEventListener('click', () => {
				this.activeTab = tab.id;
				this.showingDetail = false;
				this.expandedStatusQuestPath = null;
				this.render();
			});
		}
	}

	private updateActiveTab(): void {
		for (const [id, button] of this.tabButtons) {
			button.toggleClass('is-active', id === this.activeTab);
		}
	}

	private renderEditNotice(container: HTMLElement, quest: Quest): void {
		const editState = getQuestEditState(quest);

		if (editState === 'ready') {
			return;
		}

		const notice = container.createDiv({ cls: 'quest-edit-notice' });

		if (editState === 'migration-required') {
			notice.createEl('strong', { text: 'One-time update required' });

			notice.createEl('p', {
				text: 'This quest needs objective identifiers before editing can be enabled. Your existing objectives and completion states will be preserved.',
			});

			const updateButton = notice.createEl('button', {
				text: 'Update and enable editing',
				cls: 'mod-cta',
			});

			updateButton.addEventListener('click', () => {
				void this.approveObjectiveMigration(quest, updateButton);
			});
			return;
		}

		notice.createEl('strong', { text: 'Objective editing unavailable.' });

		notice.createEl('p', {
			text: 'This quest contains invalid or duplicate objective identifiers. Open the source note to resolve the issue before editing.',
		});
	}

	private renderQuestStatus(container: HTMLElement, quest: Quest): void {
		const displayStatus = getQuestDisplayStatus(quest);

		const status = container.createDiv({ cls: 'quest-detail-status' });

		const header = status.createDiv({ cls: 'quest-status-header' });

		const indicator = header.createDiv({ cls: 'quest-status-indicator' });

		const icon = indicator.createSpan({ cls: 'quest-status-icon' });

		setIcon(icon, QUEST_STATUS_ICONS[displayStatus]);

		indicator.createSpan({ text: QUEST_STATUS_LABELS[displayStatus] });

		const toggle = header.createEl('button', {
			cls: 'quest-status-manage',
			attr: { type: 'button' },
		});

		toggle.createSpan({ text: 'Manage status' });

		const chevron = toggle.createSpan({ cls: 'quest-status-chevron' });

		const panel = status.createDiv({ cls: 'quest-status-panel' });

		const updateExpansion = (): void => {
			const expanded = this.expandedStatusQuestPath === quest.file.path;

			panel.hidden = !expanded;

			toggle.setAttr('aria-expanded', String(expanded));

			setIcon(chevron, expanded ? 'chevron-up' : 'chevron-down');
		};

		toggle.addEventListener('click', () => {
			this.expandedStatusQuestPath =
				this.expandedStatusQuestPath === quest.file.path
					? null
					: quest.file.path;

			updateExpansion();
		});

		updateExpansion();

		const statusSelector = panel.createEl('select', {
			attr: {
				'aria-label': 'Quest status',
			},
		});

		const statuses: QuestStatus[] = ['available', 'paused', 'completed'];

		for (const value of statuses) {
			statusSelector.createEl('option', {
				value,
				text: QUEST_STATUS_LABELS[value],
			});
		}

		statusSelector.value = quest.status;

		statusSelector.addEventListener('change', () => {
			void this.updateQuestStatus(
				quest,
				statusSelector.value as QuestStatus,
				statusSelector,
			);
		});
	}

	private renderHeader(container: HTMLElement): void {
		const header = container.createDiv({ cls: 'quest-header' });
		header.createEl('h2', { text: 'Quest journal' });

		const refreshButton = header.createEl('button', {
			cls: 'clickable-icon',
			attr: { 'aria-label': 'Refresh quests' },
		});
		setIcon(refreshButton, 'refresh-cw');
		refreshButton.addEventListener('click', () => {
			void this.refresh();
		});
	}

	private renderTabs(container: HTMLElement): void {
		const tabNames: { id: JournalTab; label: string }[] = [
			{ id: 'all', label: 'All' },
			{ id: 'main', label: 'Main' },
			{ id: 'side', label: 'Side' },
			{ id: 'selected', label: 'Selected' },
		];

		for (const tab of tabNames) {
			const button = container.createEl('button', {
				text: tab.label,
				cls: this.activeTab === tab.id ? 'is-active' : '',
			});

			button.addEventListener('click', () => {
				this.activeTab = tab.id;
				this.showingDetail = false;
				this.expandedStatusQuestPath = null;
				this.render();
			});
		}
	}

	private renderQuestList(container: HTMLElement, visible: Quest[]): void {
		for (const type of ['main', 'side'] as QuestType[]) {
			const group = visible.filter((quest) => quest.type === type);
			if (group.length === 0) continue;

			container.createEl('h4', {
				text: `${type === 'main' ? 'Main' : 'Side'} Quests (${group.length})`,
			});

			for (const quest of group) {
				const row = container.createDiv({
					cls:
						'quest-list-item' +
						(quest.file.path === this.selectedPath
							? ' is-selected'
							: ''),
				});

				const displayStatus = getQuestDisplayStatus(quest);

				const icon = row.createSpan({ cls: 'quest-status-icon' });

				setIcon(icon, QUEST_STATUS_ICONS[displayStatus]);

				icon.setAttr('title', QUEST_STATUS_LABELS[displayStatus]);
				icon.setAttr('aria-label', QUEST_STATUS_LABELS[displayStatus]);

				const label = row.createDiv({ cls: 'quest-list-label' });
				label.createDiv({ text: quest.title });

				const counts = countObjectives(quest.objectives);

				label.createEl('small', {
					text: `${counts.completed}/${counts.total} objectives`,
				});

				const priorityIcon = row.createSpan({
					cls: 'quest-priority-icon',
				});

				setIcon(
					priorityIcon,
					quest.selected ? 'bookmark-check' : 'bookmark',
				);

				priorityIcon.toggleClass('is-prioritised', quest.selected);

				const priorityLabel = quest.selected
					? 'Prioritised'
					: 'Not prioritised';

				priorityIcon.setAttr('title', priorityLabel);
				priorityIcon.setAttr('aria-label', priorityLabel);

				row.addEventListener('click', () => {
					if (
						this.selectedPath !== quest.file.path ||
						!this.showingDetail
					) {
						this.objectiveExpansionOverrides.clear();
						this.expandedStatusQuestPath = null;
					}

					this.selectedPath = quest.file.path;
					this.showingDetail = true;
					this.render();
				});
			}
		}
	}

	private renderQuestDetail(
		container: HTMLElement,
		selected: Quest | undefined,
	): void {
		if (!selected) {
			container.createEl('p', {
				text: 'Select a quest to view its details.',
				cls: 'quest-muted',
			});
			return;
		}

		const back = container.createEl('button', {
			text: '← back to quests',
			cls: 'quest-back',
		});
		back.addEventListener('click', () => {
			this.objectiveExpansionOverrides.clear();
			this.showingDetail = false;
			this.expandedStatusQuestPath = null;
			this.render();
		});

		container.createEl('h2', { text: selected.title });

		this.renderQuestStatus(container, selected);

		if (selected.selected) {
			container.createDiv({ cls: 'quest-muted', text: 'Prioritised' });
		}

		this.renderEditNotice(container, selected);

		if (selected.deadline) {
			container.createEl('p', {
				text: `Deadline: ${selected.deadline}`,
				cls: 'quest-muted',
			});
		}

		container.createEl('h3', { text: 'Description' });
		container.createEl('p', {
			text: selected.description || 'No description.',
		});

		container.createEl('h3', { text: 'Objectives' });

		if (selected.objectives.length === 0) {
			container.createEl('p', {
				text: 'No objectives.',
				cls: 'quest-muted',
			});
		}

		// Render objectives
		this.renderObjectives(container, selected.objectives, selected);

		if (selected.notes) {
			container.createEl('h3', { text: 'Notes' });
			container.createEl('p', { text: selected.notes });
		}

		const openNote = container.createEl('button', {
			text: 'Open source note',
		});

		openNote.addEventListener('click', () => {
			void this.app.workspace.getLeaf('tab').openFile(selected.file);
		});
	}

	private render(): void {
		if (!this.isOpen) return;

		this.listContainer.empty();
		this.detailContainer.empty();
		this.layoutContainer.toggleClass('show-detail', this.showingDetail);
		this.updateActiveTab();

		const visible = this.getVisibleQuests();

		this.renderQuestList(this.listContainer, visible);

		const selected = visible.find(
			(quest) => quest.file.path === this.selectedPath,
		);

		this.renderQuestDetail(this.detailContainer, selected);
	}
}
