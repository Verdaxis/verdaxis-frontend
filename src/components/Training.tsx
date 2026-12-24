import React, { useState } from 'react';
import { COURSES } from '../data';
import { Course } from '../types';
import { GraduationCap, Clock, BookOpen, ArrowLeft, Award } from 'lucide-react';
import { DemoBadge } from './ui/DemoBadge';
import { useNamespace } from '../hooks/useNamespace';
import type { TFunction } from 'i18next';

const COURSE_TRANSLATION_KEYS = {
    c1: 'training.courses.c1',
    c2: 'training.courses.c2',
    c3: 'training.courses.c3',
} as const;

const localizeCourse = (course: Course, t: TFunction) => {
    const key = COURSE_TRANSLATION_KEYS[course.id as keyof typeof COURSE_TRANSLATION_KEYS];
    if (!key) return course;

    return {
        ...course,
        category: t(`${key}.category`),
        title: t(`${key}.title`),
        description: t(`${key}.description`),
        duration: t(`${key}.duration`),
        level: t(`${key}.level`),
        syllabus: course.syllabus.map((_, index) => t(`${key}.syllabus.${index}`)),
    };
};

export const Training: React.FC = () => {
    const { t, ready } = useNamespace('education');
    const [activeCourse, setActiveCourse] = useState<Course | null>(null);

    if (!ready) return null;

    if (activeCourse) {
        const course = localizeCourse(activeCourse, t);
        return (
            <div className="max-w-4xl mx-auto p-6 lg:p-10">
                <button 
                    onClick={() => setActiveCourse(null)}
                    className="flex items-center space-x-2 text-slate-500 hover:text-[#334155] dark:text-slate-400 dark:hover:text-white font-bold mb-6 transition-colors"
                >
                    <ArrowLeft size={18} />
                    <span>{t('training.backToHub')}</span>
                </button>

                <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-slate-200 dark:border-slate-700 overflow-hidden">
                    <div className="h-48 bg-[#334155] relative flex items-center justify-center">
                         <GraduationCap className="text-white/20 w-32 h-32 absolute" />
                         <div className="relative z-10 text-center p-6">
                            <span className="inline-block px-3 py-1 rounded-full bg-[#5DADE2] text-white text-xs font-bold mb-3 uppercase tracking-wider">
                                {course.category}
                            </span>
                            <h1 className="mb-3 text-3xl font-['Montserrat'] font-bold text-white">{course.title}</h1>
                            <DemoBadge>{t('training.demo')}</DemoBadge>
                         </div>
                    </div>

                    <div className="p-8">
                        <p className="text-lg text-slate-600 dark:text-slate-300 mb-8 leading-relaxed">
                            {course.description}
                        </p>

                        <div className="grid grid-cols-3 gap-6 mb-10 border-y border-slate-100 dark:border-slate-700 py-6">
                            <div className="flex items-center space-x-3">
                                <Clock className="text-[#5DADE2]" size={24} />
                                <div>
                                    <div className="text-xs text-slate-500 dark:text-slate-400 uppercase font-bold">{t('training.duration')}</div>
                                    <div className="font-bold text-[#334155] dark:text-white">{course.duration}</div>
                                </div>
                            </div>
                            <div className="flex items-center space-x-3">
                                <Award className="text-[#4CAF50]" size={24} />
                                <div>
                                    <div className="text-xs text-slate-500 dark:text-slate-400 uppercase font-bold">{t('training.level')}</div>
                                    <div className="font-bold text-[#334155] dark:text-white">{course.level}</div>
                                </div>
                            </div>
                             <div className="flex items-center space-x-3">
                                <BookOpen className="text-amber-500" size={24} />
                                <div>
                                    <div className="text-xs text-slate-500 dark:text-slate-400 uppercase font-bold">{t('training.modules')}</div>
                                    <div className="font-bold text-[#334155] dark:text-white">{t('training.units', { count: course.syllabus.length })}</div>
                                </div>
                            </div>
                        </div>

                        <h3 className="font-['Montserrat'] font-bold text-xl text-[#334155] dark:text-white mb-4">{t('training.syllabus')}</h3>
                        <div className="space-y-3 mb-8">
                            {course.syllabus.map((item, idx) => (
                                <div key={idx} className="flex items-start space-x-3 p-3 rounded-lg bg-slate-50 dark:bg-slate-700/50 border border-slate-100 dark:border-slate-700">
                                    <span className="font-bold tabular-nums text-slate-500 dark:text-slate-400" aria-hidden="true">{idx + 1}</span>
                                    <span className="text-slate-700 dark:text-slate-300 font-medium">{item}</span>
                                </div>
                            ))}
                        </div>

                        <button type="button" disabled aria-describedby="training-not-open" className="w-full cursor-not-allowed rounded-xl bg-slate-200 py-4 text-lg font-bold text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                            {t('training.enrollNow')}
                        </button>
                        <p id="training-not-open" className="mt-3 text-center text-sm text-slate-600 dark:text-slate-300">{t('training.notOpen')}</p>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="max-w-7xl mx-auto p-6 lg:p-10">
            <div className="mb-8">
                <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-3xl font-['Montserrat'] font-bold text-[#334155] dark:text-white">{t('training.pageTitle')}</h1>
                    <DemoBadge>{t('training.demo')}</DemoBadge>
                </div>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{t('training.notOpen')}</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {COURSES.map((course) => {
                    const copy = localizeCourse(course, t);
                    return <div key={course.id} className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-slate-200 dark:border-slate-700 overflow-hidden hover:shadow-md transition-shadow flex flex-col">
                        <div className="h-32 bg-slate-100 flex items-center justify-center relative overflow-hidden">
                            <div className="absolute inset-0 bg-gradient-to-br from-[#5DADE2]/20 to-transparent"></div>
                            <GraduationCap size={48} className="text-slate-300 relative z-10" />
                            <div className="absolute top-3 right-3 bg-white px-2 py-1 rounded text-xs font-bold text-slate-500 z-10 shadow-sm">
                                {copy.category}
                            </div>
                        </div>
                        
                        <div className="p-6 flex flex-col flex-1">
                            <div className="flex items-center space-x-2 text-xs text-[#5DADE2] font-bold mb-2">
                                <Clock size={12} />
                                <span>{copy.duration}</span>
                                <span>•</span>
                                <span>{copy.level}</span>
                            </div>
                            <h3 className="font-['Montserrat'] font-bold text-lg text-[#334155] dark:text-white mb-2 line-clamp-2">
                                {copy.title}
                            </h3>
                            <p className="text-sm text-slate-500 dark:text-slate-400 mb-4 line-clamp-3 flex-1">
                                {copy.description}
                            </p>
                            <button 
                                onClick={() => setActiveCourse(course)}
                                className="w-full border border-[#334155] dark:border-slate-500 text-[#334155] dark:text-slate-300 py-2 rounded-lg font-bold hover:bg-[#334155] dark:hover:bg-slate-700 hover:text-white dark:hover:text-white transition-colors"
                            >
                                {t('training.viewCourse')}
                            </button>
                        </div>
                    </div>;
                })}
            </div>
        </div>
    );
};
